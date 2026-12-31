# Licence texts kept here

These texts belong to software that is built into `versetak.exe` but whose Rust package ships no
licence text of its own. They are unchanged copies.

| File | For | Taken from |
|---|---|---|
| `LICENSE-WebView2.txt`, `NOTICE-WebView2.txt` | Microsoft's WebView2 loader, which is inside the `webview2-com-sys` crate | `LICENSE.txt` and `NOTICE.txt` of the NuGet package `Microsoft.Web.WebView2` 1.0.3800.47 |
| `LICENSE-webview2-rs.txt` | the crates `webview2-com` 0.39.1, `webview2-com-macros` 0.8.1 and `webview2-com-sys` 0.39.1 | `LICENSE` of <https://github.com/wravery/webview2-rs> at commit `edc2caf886175ccaebe86078c9cfe1ae2a187328` |
| `LICENSE-grpc-rust.txt` | the crate `tonic-prost` 0.14.11 | `LICENSE` of <https://github.com/grpc/grpc-rust> at commit `d993440cf0f035a86931e6f7dfaae35fbfe2eaa3` |

`tools\New-LicenseBundle.ps1` puts the crates' texts into `THIRD-PARTY-LICENSES.txt`. The two
WebView2 files go into every download as they are. When one of these crates gets a new version,
check that its text here is still the right one; a new `webview2-com-sys` can hold a newer loader.
