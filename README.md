# rustyHash

rustyHash is a Windows desktop utility for calculating, comparing, and exporting file hashes. It processes files on the local computer and does not upload file contents.

## Features

- Calculate MD5, SHA-1, SHA-256, SHA-384, SHA-512, and CRC32.
- Add files and folders with the file picker, drag and drop, or the optional Windows Explorer context menu.
- Include or skip subfolders when scanning a folder.
- Hash large files as a stream. rustyHash reads each file once and feeds the same chunks to every enabled algorithm, using a bounded buffer of up to 1 MiB.
- Set the number of concurrent files from one to four. The default is two.
- Follow progress for each file and the overall job, including processing speed. Stop a running job from the toolbar or by pressing `Esc`.
- Keep processing the queue when an individual file cannot be read. The results show a separate error for each failed file.
- Sort and resize columns in a virtualized results table.
- Group files with identical hashes and compare a pasted hash with completed results.
- Open a details window for selected results, including file metadata, active hashes, status, and any error.
- Copy hashes, file paths, or complete rows to the clipboard.
- Export selected results, or all results when no rows are selected, as CSV, TXT, HTML, JSON, or XML.
- Choose a system, light, or dark theme. Settings are saved locally.

SHA-256 is the only algorithm enabled by default.

MD5, SHA-1, and CRC32 are provided for compatibility. Do not use them to verify file authenticity. For an integrity check, compare SHA-256 or stronger against a trusted reference value.

## Install

The current release is for Windows x64.

### MSI installer

Run [the v1.0.0 MSI](release/v1.0.0/rustyHash_1.0.0_x64_en-US.msi) and follow the installer prompts.

### Portable ZIP

Extract [the v1.0.0 portable ZIP](release/v1.0.0/rustyHash-1.0.0-portable-x64.zip) and run `rustyHash.exe`. The portable package requires the Microsoft Edge WebView2 Runtime to be installed. The runtime is not included in the ZIP.

The [v1.0.0 checksums](release/v1.0.0/SHA256SUMS.txt) can be used to verify the downloaded packages. The MSI is unsigned, so Windows may show a security prompt when you run it.

## Use rustyHash

### Add files

Choose **Add files** or **Add folder**, or drag files and folders into the application. The folder recursion setting controls whether rustyHash scans subfolders. The optional Explorer context menu can also add a selected file or folder.

### Read results

The results table shows the file name, status, enabled hashes, size, modified time, extension, path, and identical-file group when applicable. Select a row and open **View result details** for additional metadata and hash values.

When a file cannot be read, rustyHash shows the reason on that row and continues with the remaining files. A result can also report that a file changed while it was being read.

### Compare a hash

Paste a hash into the comparison field or use **Paste from clipboard**. rustyHash ignores whitespace, accepts hexadecimal characters, and identifies the algorithm by the hash length:

| Length | Algorithm |
| ---: | --- |
| 8 | CRC32 |
| 32 | MD5 |
| 40 | SHA-1 |
| 64 | SHA-256 |
| 96 | SHA-384 |
| 128 | SHA-512 |

Matching and non-matching results are marked in the table. Files with identical hashes are assigned a group number.

### Copy and export

The Copy menu can copy a selected hash, file path, or complete row. If no rows are selected, the copy action uses all results.

The Export menu offers CSV, TXT, HTML, JSON, and XML. CSV, TXT, and HTML arrange each file's properties vertically, so the layout does not grow wider as more files are included. JSON and XML use structured records. Exporting with no selected rows includes all results.

rustyHash escapes HTML and XML values and neutralizes spreadsheet formulas in CSV output.

### Remove files

**Remove from list** only removes results from the application. It does not delete the source files. The separate **Move to Recycle Bin** action asks for confirmation before moving selected files.

## Settings

Open **Settings** to change:

- Active hash algorithms. At least one algorithm must stay enabled.
- Whether folder scans include subfolders.
- Uppercase hash display and decimal CRC32 display.
- Theme: System, Light, or Dark.
- Concurrent files: one to four workers.
- The Windows Explorer context menu.

Algorithm selection and folder recursion apply to files added after you save them. Hash casing, CRC32 display, and theme settings also update the current results view. The worker count applies when a job starts. The Explorer integration is registered for the current Windows user under `HKCU` and does not require administrator rights. On Windows 11, the menu may appear under **Show more options**.

## Privacy and file handling

- Hashing, comparisons, and exports run locally. rustyHash does not use telemetry or an online hash lookup.
- File access and hashing happen in the Rust backend. The frontend does not receive filesystem or shell permissions.
- Files are read in chunks instead of being loaded entirely into memory.
- Symbolic links and NTFS junctions are skipped during folder scans by default.
- CSV formula protection and HTML/XML escaping are applied during export.
- Removing a row does not alter the file. Moving a file to the Recycle Bin requires an explicit confirmation.

## Limits

- A scan accepts up to 50,000 files per job.
- An export accepts up to 100,000 result rows.
- The current application targets Windows x64. macOS and Linux builds are not supported.
- Wildcard scanning, a standalone command-line interface, permanent deletion, and process DLL scanning are outside the current MVP.

## Build from source

### Requirements

- Windows x64
- Rust stable
- Node.js and npm
- Microsoft C++ Build Tools and the Windows SDK
- Microsoft Edge WebView2 Runtime to run the desktop application

### Development

```powershell
npm install
npm run tauri -- dev
```

### Checks

```powershell
npm test
npm run build
cargo fmt --all --manifest-path src-tauri/Cargo.toml -- --check
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings -A non_snake_case
```

The Clippy command allows the existing `non_snake_case` warning for the Rust crate name.

### Build the MSI

```powershell
npm run tauri -- build --bundles msi
```

The release executable and MSI are written under `src-tauri/target/release/`; the MSI is in the `bundle/msi` subdirectory. The portable ZIP is packaged separately from the release executable.

## License

rustyHash is distributed under the MIT License. See [LICENSE](LICENSE).

