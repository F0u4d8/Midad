//! macOS services: the system spell checker and the Trash. On Windows, the Recycle Bin.

use tauri::AppHandle;

/// AppKit's spell checker wants the main thread.
async fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || drop(tx.send(f()))).map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

/// Both "normalized" and "normalised" are fine.
fn dialects(langs: Vec<String>) -> Vec<String> {
    langs.into_iter().flat_map(|l| if l == "en" { vec![l, "en_GB".into()] } else { vec![l] }).collect()
}

/// The words that every language in `langs` (e.g. "en", "fr") rejects.
#[tauri::command]
pub async fn spell_check(words: Vec<String>, langs: Vec<String>, app: AppHandle) -> Result<Vec<String>, String> {
    on_main(&app, move || {
        dialects(langs).iter().fold(words, |left, lang| if left.is_empty() { left } else { misspelled(&left, lang) })
    })
    .await
}

#[tauri::command]
pub async fn spell_guesses(word: String, langs: Vec<String>, app: AppHandle) -> Result<Vec<String>, String> {
    on_main(&app, move || {
        let mut all = Vec::new();
        for g in dialects(langs).iter().flat_map(|l| guesses(&word, l).into_iter().take(4)) {
            if !all.contains(&g) {
                all.push(g);
            }
        }
        all
    })
    .await
}

/// Adds to the user's macOS dictionary, which other apps use too.
#[tauri::command]
pub async fn spell_learn(word: String, app: AppHandle) -> Result<(), String> {
    on_main(&app, move || learn(&word)).await
}

#[tauri::command]
pub fn trash(path: String) -> Result<(), String> {
    move_to_trash(&path)
}

#[cfg(target_os = "macos")]
mod imp {
    use objc2_app_kit::NSSpellChecker;
    use objc2_foundation::{NSFileManager, NSRange, NSString, NSURL};

    /// One call per misspelling, not per word: the words go in as lines of one text. On its own
    /// line each word is judged alone; inside sentences macOS overlooks many Arabic mistakes.
    pub fn misspelled(words: &[String], lang: &str) -> Vec<String> {
        let checker = NSSpellChecker::sharedSpellChecker();
        checker.setAutomaticallyIdentifiesLanguages(false);
        let lang = NSString::from_str(lang);
        let text = NSString::from_str(&words.join("\n"));
        let mut starts = Vec::with_capacity(words.len()); // in UTF-16 units, like NSRange
        let mut end = 0;
        for w in words {
            starts.push(end);
            end += w.encode_utf16().count() + 1;
        }
        let mut out = Vec::new();
        let mut at = 0;
        while at < end {
            // SAFETY: a null word count is allowed.
            let r = unsafe {
                checker.checkSpellingOfString_startingAt_language_wrap_inSpellDocumentWithTag_wordCount(
                    &text, at as isize, Some(&lang), false, 0, std::ptr::null_mut(),
                )
            };
            if r.length == 0 {
                break;
            }
            let i = starts.partition_point(|s| *s <= r.location) - 1; // may start inside the word
            out.push(words[i].clone());
            // Resume at the line break: starting right at a word makes macOS skip that word.
            at = starts.get(i + 1).map_or(end, |next| next - 1);
        }
        out
    }

    pub fn guesses(word: &str, lang: &str) -> Vec<String> {
        let text = NSString::from_str(word);
        NSSpellChecker::sharedSpellChecker()
            .guessesForWordRange_inString_language_inSpellDocumentWithTag(
                NSRange::new(0, text.length()), &text, Some(&NSString::from_str(lang)), 0,
            )
            .map(|a| a.iter().map(|s| s.to_string()).collect())
            .unwrap_or_default()
    }

    pub fn learn(word: &str) {
        NSSpellChecker::sharedSpellChecker().learnWord(&NSString::from_str(word));
    }

    pub fn move_to_trash(path: &str) -> Result<(), String> {
        let url = NSURL::fileURLWithPath(&NSString::from_str(path));
        NSFileManager::defaultManager()
            .trashItemAtURL_resultingItemURL_error(&url, None)
            .map_err(|e| e.localizedDescription().to_string())
    }
}

// ponytail: no spelling yet; Windows has its own checker (ISpellChecker), without Arabic on many PCs.
#[cfg(windows)]
mod imp {
    pub fn misspelled(_: &[String], _: &str) -> Vec<String> {
        Vec::new()
    }
    pub fn guesses(_: &str, _: &str) -> Vec<String> {
        Vec::new()
    }
    pub fn learn(_: &str) {}
    pub fn move_to_trash(path: &str) -> Result<(), String> {
        trash::delete(crate::sys::native(path)).map_err(|e| e.to_string())
    }
}
use imp::{guesses, learn, misspelled, move_to_trash};

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn finds_misspelled_words() {
        let check = |words: &[&str], lang| misspelled(&words.iter().map(|w| w.to_string()).collect::<Vec<_>>(), lang);
        assert_eq!(check(&["sentense", "cat", "a", "chatt"], "en"), ["sentense", "chatt"]);
        assert_eq!(check(&["sentense", "chatt", "corecte"], "en"), ["sentense", "chatt", "corecte"]);
        assert!(guesses("sentense", "en").contains(&"sentence".to_string()));
        // French and Arabic dictionaries may be missing on a bare CI machine; there they flag nothing.
        assert!(!check(&["école", "المدرسة"], "fr").contains(&"école".to_string()));
        assert!(check(&[], "en").is_empty());
    }
}
