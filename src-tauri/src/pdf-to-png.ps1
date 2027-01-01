# The first page of a PDF as a PNG, with Windows's own PDF reader: pdf-to-png.ps1 in.pdf out.png
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$withResult = $asTask | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }
$withoutResult = $asTask | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' }
function Wait-For($operation, $type) { $withResult.MakeGenericMethod($type).Invoke($null, @($operation)).GetAwaiter().GetResult() }

$file = Wait-For ([Windows.Storage.StorageFile]::GetFileFromPathAsync((Get-Item -LiteralPath $args[0]).FullName)) ([Windows.Storage.StorageFile])
$page = (Wait-For ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])).GetPage(0)
$options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
if ($page.Size.Width -ge $page.Size.Height) { $options.DestinationWidth = 2000 } else { $options.DestinationHeight = 2000 }
$out = [IO.File]::Create((Join-Path (Get-Location) $args[1]))
$withoutResult.Invoke($null, @($page.RenderToStreamAsync([IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($out), $options))).GetAwaiter().GetResult()
$out.Close()
