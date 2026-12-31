//! Pipe between the frontend's LSP client and a texlab child process.
//! Rust only frames messages (`Content-Length` headers); it never inspects them.

use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::ChildStdin,
    sync::Mutex,
};

#[derive(Default)]
pub struct Lsp(Mutex<Option<ChildStdin>>);

/// Send one JSON-RPC message to texlab, starting it on first use.
/// Server messages arrive in the frontend as `lsp` events; `lsp-exit` tells it that texlab is gone,
/// so it can introduce itself to a new one.
#[tauri::command]
pub async fn lsp_send(message: String, app: AppHandle, lsp: State<'_, Lsp>) -> Result<(), String> {
    let mut slot = lsp.0.lock().await;
    if slot.is_none() {
        *slot = Some(start(app)?);
    }
    let stdin = slot.as_mut().unwrap();
    let framed = format!("Content-Length: {}\r\n\r\n{}", message.len(), message);
    stdin.write_all(framed.as_bytes()).await.map_err(|e| e.to_string())
}

fn start(app: AppHandle) -> Result<ChildStdin, String> {
    let mut child = crate::command("texlab")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("could not start texlab: {e}"))?;
    let stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    tauri::async_runtime::spawn(async move {
        let _child = child; // lives as long as the reader
        while let Some(msg) = read_message(&mut stdout).await {
            let _ = app.emit("lsp", msg);
        }
        *app.state::<Lsp>().0.lock().await = None; // the next message starts a new one
        let _ = app.emit("lsp-exit", ());
    });
    Ok(stdin)
}

async fn read_message<R: AsyncBufRead + Unpin>(r: &mut R) -> Option<String> {
    let mut len = None;
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).await.ok()? == 0 {
            return None; // EOF: server exited
        }
        match line.trim_end() {
            "" => break,
            h => {
                if let Some(v) = h.strip_prefix("Content-Length:") {
                    len = v.trim().parse().ok();
                }
            }
        }
    }
    let mut buf = vec![0; len?];
    r.read_exact(&mut buf).await.ok()?;
    String::from_utf8(buf).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reads_framed_messages() {
        let body = r#"{"msg":"مرحبا"}"#; // multi-byte: length is in bytes
        let input = format!(
            "Content-Length: {}\r\nContent-Type: application/vscode-jsonrpc\r\n\r\n{body}Content-Length: 2\r\n\r\n{{}}",
            body.len()
        );
        let mut r = BufReader::new(input.as_bytes());
        assert_eq!(read_message(&mut r).await.as_deref(), Some(body));
        assert_eq!(read_message(&mut r).await.as_deref(), Some("{}"));
        assert_eq!(read_message(&mut r).await, None);
    }
}
