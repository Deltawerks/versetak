//! Gives `versetak.exe` its icon, the two tray pictures, its version information and its
//! application manifest. The numbers of the pictures are those in `src/tray/window.rs`.

/// Version 6 of the common controls draws the join question. Knowing about each screen's scaling
/// is what keeps the tray icon sharp.
const MANIFEST: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0"
        processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
    </windowsSettings>
  </application>
</assembly>
"#;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let pictures = [
        ("assets/versetak.ico", "1"),
        ("assets/tray-idle.ico", "2"),
        ("assets/tray-live.ico", "3"),
    ];
    let mut resource = winresource::WindowsResource::new();
    for (file, id) in pictures {
        println!("cargo:rerun-if-changed={file}");
        resource.set_icon_with_id(file, id);
    }
    // The version numbers are the crate's.
    resource
        .set("ProductName", "VerseTAK")
        .set("FileDescription", "VerseTAK team tracker")
        .set("CompanyName", "DeltaWerks LLC")
        .set("LegalCopyright", "© 2026 DeltaWerks LLC")
        .set("OriginalFilename", "versetak.exe")
        .set("InternalName", "versetak")
        .set_language(0x0409)
        .set_manifest(MANIFEST);
    resource
        .compile_for("versetak")
        .expect("the resource compiler of the Windows SDK");
}
