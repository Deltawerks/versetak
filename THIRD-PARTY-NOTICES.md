# Third-party notices

VerseTAK itself comes under the PolyForm Strict License 1.0.0 (see `LICENSE`). The program is built from,
and its release downloads contain, the third-party software listed here. That software stays
under its own terms, and VerseTAK's licence does not limit what those terms allow.

## Cloud Imperium Games: Star Citizen SDK

VerseTAK reads the game's local telemetry through the `sc-telemetry-proto` crate from the
Star Citizen SDK (<https://github.com/cig-oss/starcitizen-sdk>, revision
`6142464dc436238ea2b69ba714de5605272742ea`). The Star Citizen SDK comes under CIG's **Star Citizen
Developer Terms and Licence**. Its licence text and its notice are in the download. That is
not an open-source licence, and VerseTAK's own licence does not apply to the SDK.

None of the SDK's files are in this repository. A compiled
`versetak.exe` contains code generated from the SDK's telemetry definitions, so every release
download includes the SDK's licence text (`LICENSE-StarCitizen-SDK.txt`) and notice
(`NOTICE-StarCitizen-SDK.txt`). Recipients take their licence to that material directly from
RSI, as its terms say.

VerseTAK is independent and is neither endorsed nor supported by RSI or Cloud Imperium
Games. Star Citizen is a trademark of Cloud Imperium Rights LLC.

## Rust crates

The release build of the program links these crates. Licence expressions are the ones each crate
declares. The licence texts the crates ship are collected in `THIRD-PARTY-LICENSES.txt` in every
release download; that file is made from the licence files in each crate's source. For a crate that
ships no licence file of its own, it holds the licence text from that crate's repository.

| Crate | Version | Licence |
|---|---|---|
| anstream | 1.0.1 | MIT OR Apache-2.0 |
| anstyle | 1.0.15 | MIT OR Apache-2.0 |
| anstyle-parse | 1.0.1 | MIT OR Apache-2.0 |
| anstyle-query | 1.1.6 | MIT OR Apache-2.0 |
| anstyle-wincon | 3.0.12 | MIT OR Apache-2.0 |
| anyhow | 1.0.105 | MIT OR Apache-2.0 |
| async-trait | 0.1.92 | MIT OR Apache-2.0 |
| atomic-waker | 1.1.2 | Apache-2.0 OR MIT |
| axum | 0.8.9 | MIT |
| axum-core | 0.5.6 | MIT |
| base64 | 0.22.1 | MIT OR Apache-2.0 |
| base64 | 0.23.1 | MIT OR Apache-2.0 |
| bitflags | 2.13.2 | MIT OR Apache-2.0 |
| block-buffer | 0.10.4 | MIT OR Apache-2.0 |
| bytes | 1.12.2 | MIT |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 |
| chrono | 0.4.46 | MIT OR Apache-2.0 |
| clap | 4.6.10 | MIT OR Apache-2.0 |
| clap_builder | 4.6.10 | MIT OR Apache-2.0 |
| clap_derive | 4.6.9 | MIT OR Apache-2.0 |
| clap_lex | 1.1.2 | MIT OR Apache-2.0 |
| colorchoice | 1.0.6 | MIT OR Apache-2.0 |
| cookie | 0.18.4 | MIT OR Apache-2.0 |
| cpufeatures | 0.2.17 | MIT OR Apache-2.0 |
| crypto-common | 0.1.7 | MIT OR Apache-2.0 |
| curve25519-dalek | 4.1.3 | BSD-3-Clause |
| curve25519-dalek-derive | 0.1.1 | MIT/Apache-2.0 |
| deranged | 0.5.9 | MIT OR Apache-2.0 |
| digest | 0.10.7 | MIT OR Apache-2.0 |
| displaydoc | 0.2.7 | MIT OR Apache-2.0 |
| dpi | 0.1.2 | Apache-2.0 AND MIT |
| dunce | 1.0.5 | CC0-1.0 OR MIT-0 OR Apache-2.0 |
| ed25519 | 2.2.3 | Apache-2.0 OR MIT |
| ed25519-dalek | 2.2.0 | BSD-3-Clause |
| either | 1.19.0 | MIT OR Apache-2.0 |
| equivalent | 1.0.3 | Apache-2.0 OR MIT |
| fnv | 1.0.7 | Apache-2.0 / MIT |
| form_urlencoded | 1.2.3 | MIT OR Apache-2.0 |
| futures-channel | 0.3.34 | MIT OR Apache-2.0 |
| futures-core | 0.3.34 | MIT OR Apache-2.0 |
| futures-sink | 0.3.34 | MIT OR Apache-2.0 |
| futures-task | 0.3.34 | MIT OR Apache-2.0 |
| futures-util | 0.3.34 | MIT OR Apache-2.0 |
| generic-array | 0.14.7 | MIT |
| getrandom | 0.4.4 | MIT OR Apache-2.0 |
| h2 | 0.4.21 | MIT |
| hashbrown | 0.17.2 | MIT OR Apache-2.0 |
| heck | 0.5.0 | MIT OR Apache-2.0 |
| http | 1.6.0 | MIT OR Apache-2.0 |
| http-body | 1.1.0 | MIT |
| http-body-util | 0.1.5 | MIT |
| httparse | 1.10.1 | MIT OR Apache-2.0 |
| httpdate | 1.0.4 | MIT OR Apache-2.0 |
| hyper | 1.13.1 | MIT |
| hyper-timeout | 0.5.2 | MIT OR Apache-2.0 |
| hyper-tls | 0.6.0 | MIT/Apache-2.0 |
| hyper-util | 0.1.22 | MIT |
| icu_collections | 2.4.0 | Unicode-3.0 |
| icu_locale_core | 2.4.0 | Unicode-3.0 |
| icu_normalizer | 2.4.0 | Unicode-3.0 |
| icu_normalizer_data | 2.4.0 | Unicode-3.0 |
| icu_properties | 2.4.0 | Unicode-3.0 |
| icu_properties_data | 2.4.0 | Unicode-3.0 |
| icu_provider | 2.4.0 | Unicode-3.0 |
| idna | 1.1.0 | MIT OR Apache-2.0 |
| idna_adapter | 1.2.2 | Apache-2.0 OR MIT |
| indexmap | 2.15.0 | Apache-2.0 OR MIT |
| ipnet | 2.12.3 | MIT OR Apache-2.0 |
| is_terminal_polyfill | 1.70.2 | MIT OR Apache-2.0 |
| itertools | 0.15.0 | MIT OR Apache-2.0 |
| itoa | 1.0.19 | MIT OR Apache-2.0 |
| libc | 0.2.192 | MIT OR Apache-2.0 |
| litemap | 0.8.3 | Unicode-3.0 |
| log | 0.4.35 | MIT OR Apache-2.0 |
| matchit | 0.8.4 | MIT AND BSD-3-Clause |
| memchr | 2.8.4 | Unlicense OR MIT |
| mime | 0.3.18 | MIT OR Apache-2.0 |
| mio | 1.2.6 | MIT |
| native-tls | 0.2.18 | MIT OR Apache-2.0 |
| num-conv | 0.2.2 | MIT OR Apache-2.0 |
| num-traits | 0.2.19 | MIT OR Apache-2.0 |
| once_cell_polyfill | 1.70.2 | MIT OR Apache-2.0 |
| percent-encoding | 2.3.2 | MIT OR Apache-2.0 |
| pin-project | 1.2.0 | Apache-2.0 OR MIT |
| pin-project-internal | 1.2.0 | Apache-2.0 OR MIT |
| pin-project-lite | 0.2.19 | Apache-2.0 OR MIT |
| potential_utf | 0.1.6 | Unicode-3.0 |
| powerfmt | 0.2.1 | MIT OR Apache-2.0 |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 |
| prost | 0.14.6 | Apache-2.0 |
| prost-derive | 0.14.6 | Apache-2.0 |
| quick-xml | 0.43.0 | MIT |
| quote | 1.0.47 | MIT OR Apache-2.0 |
| raw-window-handle | 0.6.2 | MIT OR Apache-2.0 OR Zlib |
| reqwest | 0.13.5 | MIT OR Apache-2.0 |
| rustls-pki-types | 1.16.0 | MIT OR Apache-2.0 |
| ryu | 1.0.23 | Apache-2.0 OR BSL-1.0 |
| schannel | 0.1.31 | MIT |
| serde | 1.0.230 | MIT OR Apache-2.0 |
| serde_core | 1.0.230 | MIT OR Apache-2.0 |
| serde_derive | 1.0.230 | MIT OR Apache-2.0 |
| serde_json | 1.0.157 | MIT OR Apache-2.0 |
| serde_urlencoded | 0.7.1 | MIT/Apache-2.0 |
| sha2 | 0.10.9 | MIT OR Apache-2.0 |
| signature | 2.2.0 | Apache-2.0 OR MIT |
| slab | 0.4.12 | MIT |
| smallvec | 1.16.7 | MIT OR Apache-2.0 |
| socket2 | 0.6.7 | MIT OR Apache-2.0 |
| stable_deref_trait | 1.2.1 | MIT OR Apache-2.0 |
| strsim | 0.11.1 | MIT |
| subtle | 2.6.1 | BSD-3-Clause |
| syn | 2.0.119 | MIT OR Apache-2.0 |
| syn | 3.0.10 | MIT OR Apache-2.0 |
| sync_wrapper | 1.0.3 | Apache-2.0 |
| synstructure | 0.14.0 | MIT |
| thiserror | 2.0.21 | MIT OR Apache-2.0 |
| thiserror-impl | 2.0.21 | MIT OR Apache-2.0 |
| time | 0.3.55 | MIT OR Apache-2.0 |
| time-core | 0.1.9 | MIT OR Apache-2.0 |
| time-macros | 0.2.32 | MIT OR Apache-2.0 |
| tinystr | 0.8.5 | Unicode-3.0 |
| tokio | 1.55.0 | MIT |
| tokio-macros | 2.7.2 | MIT |
| tokio-native-tls | 0.3.1 | MIT |
| tokio-stream | 0.1.19 | MIT |
| tokio-util | 0.7.20 | MIT |
| tonic | 0.14.11 | MIT |
| tonic-prost | 0.14.11 | MIT |
| tower | 0.5.3 | MIT |
| tower-http | 0.6.11 | MIT |
| tower-layer | 0.3.3 | MIT |
| tower-service | 0.3.3 | MIT |
| tracing | 0.1.45 | MIT |
| tracing-attributes | 0.1.32 | MIT |
| tracing-core | 0.1.37 | MIT |
| try-lock | 0.2.5 | MIT |
| typenum | 1.20.1 | MIT OR Apache-2.0 |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 |
| url | 2.5.9 | MIT OR Apache-2.0 |
| utf8_iter | 1.1.0 | Apache-2.0 OR MIT |
| utf8parse | 0.2.2 | Apache-2.0 OR MIT |
| utf_types | 1.0.0 | Apache-2.0 OR MIT |
| want | 0.3.2 | MIT |
| webview2-com | 0.39.1 | MIT |
| webview2-com-macros | 0.8.1 | MIT |
| webview2-com-sys | 0.39.1 | MIT |
| windows | 0.62.2 | MIT OR Apache-2.0 |
| windows-collections | 0.3.2 | MIT OR Apache-2.0 |
| windows-core | 0.62.2 | MIT OR Apache-2.0 |
| windows-future | 0.3.2 | MIT OR Apache-2.0 |
| windows-implement | 0.60.2 | MIT OR Apache-2.0 |
| windows-interface | 0.59.3 | MIT OR Apache-2.0 |
| windows-link | 0.101.0 | MIT OR Apache-2.0 |
| windows-link | 0.2.1 | MIT OR Apache-2.0 |
| windows-numerics | 0.3.1 | MIT OR Apache-2.0 |
| windows-registry | 0.101.0 | MIT OR Apache-2.0 |
| windows-result | 0.101.0 | MIT OR Apache-2.0 |
| windows-result | 0.4.1 | MIT OR Apache-2.0 |
| windows-strings | 0.101.0 | MIT OR Apache-2.0 |
| windows-strings | 0.5.1 | MIT OR Apache-2.0 |
| windows-sys | 0.101.0 | MIT OR Apache-2.0 |
| windows-sys | 0.61.2 | MIT OR Apache-2.0 |
| windows-threading | 0.2.1 | MIT OR Apache-2.0 |
| windows-version | 0.1.7 | MIT OR Apache-2.0 |
| writeable | 0.6.4 | Unicode-3.0 |
| wry | 0.58.2 | Apache-2.0 OR MIT |
| yoke | 0.8.4 | Unicode-3.0 |
| yoke-derive | 0.8.4 | Unicode-3.0 |
| zerofrom | 0.1.8 | Unicode-3.0 |
| zerofrom-derive | 0.1.8 | Unicode-3.0 |
| zeroize | 1.9.2 | Apache-2.0 OR MIT |
| zerotrie | 0.2.5 | Unicode-3.0 |
| zerovec | 0.11.9 | Unicode-3.0 |
| zerovec-derive | 0.11.7 | Unicode-3.0 |
| zmij | 1.0.23 | MIT |

These crates only take part in building: they put the icon and the version information into
`versetak.exe`.

| Crate | Version | Licence |
|---|---|---|
| version_check | 0.9.5 | MIT/Apache-2.0 |
| winresource | 0.1.34 | MIT |

## Microsoft WebView2 loader

The overlay shows its page with Microsoft Edge WebView2. The small library that finds and starts
WebView2 is Microsoft's, not a Rust crate: it comes ready-made inside the `webview2-com-sys` crate
and is linked into `versetak.exe`. That crate's MIT licence is for the Rust code around it; the
library stays under Microsoft's own terms. Every release download from 0.2.5 on includes
Microsoft's licence text for it (`LICENSE-WebView2.txt`) and its notice (`NOTICE-WebView2.txt`). The
WebView2 Runtime itself is not part of any VerseTAK download.

| Component | Version | Terms |
|---|---|---|
| WebView2 loader (`WebView2LoaderStatic.lib`), from Microsoft's WebView2 SDK, the NuGet package `Microsoft.Web.WebView2` | 1.0.3800.47 | `LICENSE-WebView2.txt`, the licence text that comes with that package |

## Rust standard library

Like every Rust program, `versetak.exe` contains parts of the Rust standard library (Apache-2.0
OR MIT, copyright its contributors) and of the libraries the standard library is built from.
Their licence texts and copyright notices are in `THIRD-PARTY-LICENSES-Rust.html` in every
release download from 0.2.3 on: the file the Rust project publishes for this purpose with the
compiler that built the release.

## Website

Every page of the site, the landing page included, loads the Orbitron and Roboto Condensed fonts
(SIL Open Font License 1.1) from Google Fonts. The site loads the Firebase JavaScript SDK
(Apache-2.0) from Google's servers as soon as a page needs the hub: a board, your profile, an org's
page, and the home page once it lists ops you had open or this browser has an account. The demo
does not load it.

The spoken low-health alert on the site is a synthetic voice generated with ElevenLabs
text-to-speech.
