use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Write};
use std::path::Path;

use quick_xml::events::{BytesDecl, BytesEnd, BytesStart, BytesText, Event};
use quick_xml::Writer as XmlWriter;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::hasher::Algorithm;

pub const MAX_EXPORT_ROWS: usize = 100_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    Csv,
    Txt,
    Html,
    Json,
    Xml,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportOptions {
    pub algorithms: Vec<Algorithm>,
    pub uppercase_hashes: bool,
    pub crc32_decimal: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportRow {
    pub name: String,
    pub status: String,
    pub identical_group: Option<u32>,
    pub match_state: String,
    pub hashes: BTreeMap<Algorithm, String>,
    pub size: u64,
    pub modified_ms: Option<i64>,
    pub extension: String,
    pub path: String,
    pub duration_ms: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Error)]
pub enum ExportError {
    #[error("No data to export.")]
    EmptyRows,
    #[error("Export row limit exceeded ({MAX_EXPORT_ROWS}).")]
    TooManyRows,
    #[error("The export destination is invalid.")]
    InvalidDestination,
    #[error("Could not write the export file: {0}")]
    Io(#[from] io::Error),
    #[error("Could not create CSV: {0}")]
    Csv(#[from] csv::Error),
    #[error("Could not create JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Could not create XML: {0}")]
    Xml(String),
}

/// Netralkan spreadsheet formula injection pada CSV/TSV.
pub fn neutralize_formula(value: &str) -> String {
    if matches!(
        value.chars().next(),
        Some('=' | '+' | '-' | '@' | '\t' | '\r')
    ) {
        let mut s = String::with_capacity(value.len() + 1);
        s.push('\'');
        s.push_str(value);
        s
    } else {
        value.to_string()
    }
}

pub fn escape_html(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn format_hash_value(alg: Algorithm, raw: &str, options: &ExportOptions) -> String {
    if alg == Algorithm::Crc32 && options.crc32_decimal {
        if let Ok(v) = u32::from_str_radix(raw, 16) {
            return v.to_string();
        }
    }
    if options.uppercase_hashes {
        raw.to_ascii_uppercase()
    } else {
        raw.to_ascii_lowercase()
    }
}

fn build_fields(row: &ExportRow, options: &ExportOptions) -> Vec<(String, String)> {
    let mut fields = vec![
        ("File name".to_string(), row.name.clone()),
        ("Status".to_string(), row.status.clone()),
    ];

    if let Some(group) = row.identical_group {
        fields.push(("Identical group".to_string(), format!("Group {group}")));
    }
    if !row.match_state.is_empty() {
        fields.push(("Match".to_string(), row.match_state.clone()));
    }

    for alg in &options.algorithms {
        if let Some(hash) = row.hashes.get(alg) {
            fields.push((
                alg.as_label().to_string(),
                format_hash_value(*alg, hash, options),
            ));
        }
    }

    fields.push(("Size (bytes)".to_string(), row.size.to_string()));
    if let Some(modified_ms) = row.modified_ms {
        fields.push(("Modified (epoch ms)".to_string(), modified_ms.to_string()));
    }
    if !row.extension.is_empty() {
        fields.push(("Extension".to_string(), row.extension.clone()));
    }
    fields.push(("Path".to_string(), row.path.clone()));
    if let Some(duration_ms) = row.duration_ms {
        fields.push(("Hash duration (ms)".to_string(), duration_ms.to_string()));
    }
    if let Some(error) = &row.error {
        fields.push(("Error".to_string(), error.clone()));
    }
    fields
}

pub fn render_csv(rows: &[ExportRow], options: &ExportOptions) -> Result<String, ExportError> {
    let mut wtr = csv::WriterBuilder::new()
        .flexible(true)
        .from_writer(Vec::new());
    wtr.write_record(["Information", "Value"])?;

    for (row_index, row) in rows.iter().enumerate() {
        if row_index > 0 {
            wtr.write_record(std::iter::empty::<&str>())?;
        }
        for (field, value) in build_fields(row, options) {
            wtr.write_record([neutralize_formula(&field), neutralize_formula(&value)])?;
        }
    }

    let bytes = wtr.into_inner().map_err(|e| e.into_error())?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn render_txt(rows: &[ExportRow], options: &ExportOptions) -> String {
    let mut out = String::new();
    for (row_index, row) in rows.iter().enumerate() {
        if row_index > 0 {
            out.push('\n');
        }
        for (field, value) in build_fields(row, options) {
            let safe_value = value.replace(['\t', '\r', '\n'], " ");
            out.push_str(&field);
            out.push_str(": ");
            out.push_str(&neutralize_formula(&safe_value));
            out.push('\n');
        }
    }
    out
}

pub fn render_html(rows: &[ExportRow], options: &ExportOptions) -> String {
    let mut out = String::new();
    out.push_str("<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n");
    out.push_str("<title>Hash report - rustyHash</title>\n<style>\n");
    out.push_str("body{font-family:'Segoe UI',system-ui,sans-serif;font-size:13px;color:#17202e;background:#f7f8fa;margin:16px}\n");
    out.push_str("h1{font-size:16px;margin:0 0 12px}\n");
    out.push_str(".file-result{padding:12px 0;border-bottom:1px solid #d5d9e0}\n");
    out.push_str(".file-result h2{font-size:14px;margin:0 0 8px;overflow-wrap:anywhere}\n");
    out.push_str("dl{margin:0}\n.field{padding:6px 0;border-top:1px solid #e5e7eb}\n");
    out.push_str("dt{font-weight:600;color:#4b5563}\n");
    out.push_str("dd{margin:2px 0 0;overflow-wrap:anywhere;white-space:pre-wrap}\n");
    out.push_str("dd.mono{font-family:'Cascadia Mono',Consolas,monospace;font-size:12px;word-break:break-all}\n");
    out.push_str("</style>\n</head>\n<body>\n");
    let file_label = if rows.len() == 1 { "file" } else { "files" };
    out.push_str(&format!(
        "<h1>rustyHash report ({} {})</h1>\n",
        rows.len(),
        file_label
    ));

    for row in rows {
        out.push_str("<section class=\"file-result\">\n<h2>");
        out.push_str(&escape_html(&row.name));
        out.push_str("</h2>\n<dl>\n");
        for (field, value) in build_fields(row, options).into_iter().skip(1) {
            let is_mono = field == "Path"
                || options
                    .algorithms
                    .iter()
                    .any(|algorithm| algorithm.as_label() == field);
            out.push_str("<div class=\"field\"><dt>");
            out.push_str(&escape_html(&field));
            out.push_str("</dt><dd");
            if is_mono {
                out.push_str(" class=\"mono\"");
            }
            out.push('>');
            out.push_str(&escape_html(&value));
            out.push_str("</dd></div>\n");
        }
        out.push_str("</dl>\n</section>\n");
    }

    out.push_str("</body>\n</html>\n");
    out
}

#[derive(Serialize)]
struct JsonExportPayload<'a> {
    app: &'static str,
    algorithms: Vec<&'static str>,
    count: usize,
    rows: Vec<JsonExportRow<'a>>,
}

#[derive(Serialize)]
struct JsonExportRow<'a> {
    name: &'a str,
    status: &'a str,
    identical_group: Option<u32>,
    match_state: &'a str,
    hashes: BTreeMap<&'static str, String>,
    size: u64,
    modified_ms: Option<i64>,
    extension: &'a str,
    path: &'a str,
    duration_ms: Option<u64>,
    error: Option<&'a str>,
}

pub fn render_json(rows: &[ExportRow], options: &ExportOptions) -> Result<String, ExportError> {
    let payload = JsonExportPayload {
        app: "rustyHash",
        algorithms: options.algorithms.iter().map(|a| a.as_label()).collect(),
        count: rows.len(),
        rows: rows
            .iter()
            .map(|r| {
                let mut hashes = BTreeMap::new();
                for alg in &options.algorithms {
                    if let Some(raw) = r.hashes.get(alg) {
                        hashes.insert(alg.as_label(), format_hash_value(*alg, raw, options));
                    }
                }
                JsonExportRow {
                    name: &r.name,
                    status: &r.status,
                    identical_group: r.identical_group,
                    match_state: &r.match_state,
                    hashes,
                    size: r.size,
                    modified_ms: r.modified_ms,
                    extension: &r.extension,
                    path: &r.path,
                    duration_ms: r.duration_ms,
                    error: r.error.as_deref(),
                }
            })
            .collect(),
    };
    Ok(serde_json::to_string_pretty(&payload)?)
}

fn write_xml_elem(
    writer: &mut XmlWriter<Vec<u8>>,
    tag: &str,
    text: &str,
) -> Result<(), ExportError> {
    writer
        .write_event(Event::Start(BytesStart::new(tag)))
        .map_err(|e| ExportError::Xml(e.to_string()))?;
    writer
        .write_event(Event::Text(BytesText::new(text)))
        .map_err(|e| ExportError::Xml(e.to_string()))?;
    writer
        .write_event(Event::End(BytesEnd::new(tag)))
        .map_err(|e| ExportError::Xml(e.to_string()))?;
    Ok(())
}

pub fn render_xml(rows: &[ExportRow], options: &ExportOptions) -> Result<String, ExportError> {
    let mut writer = XmlWriter::new_with_indent(Vec::new(), b' ', 2);
    writer
        .write_event(Event::Decl(BytesDecl::new("1.0", Some("UTF-8"), None)))
        .map_err(|e| ExportError::Xml(e.to_string()))?;

    let mut root = BytesStart::new("rustyHash");
    let count_str = rows.len().to_string();
    root.push_attribute(("count", count_str.as_str()));
    writer
        .write_event(Event::Start(root))
        .map_err(|e| ExportError::Xml(e.to_string()))?;

    for row in rows {
        writer
            .write_event(Event::Start(BytesStart::new("file")))
            .map_err(|e| ExportError::Xml(e.to_string()))?;
        write_xml_elem(&mut writer, "name", &row.name)?;
        write_xml_elem(&mut writer, "status", &row.status)?;
        if let Some(g) = row.identical_group {
            write_xml_elem(&mut writer, "identical_group", &g.to_string())?;
        }
        write_xml_elem(&mut writer, "match_state", &row.match_state)?;
        for alg in &options.algorithms {
            if let Some(raw) = row.hashes.get(alg) {
                let mut h_elem = BytesStart::new("hash");
                h_elem.push_attribute(("algorithm", alg.as_label()));
                writer
                    .write_event(Event::Start(h_elem))
                    .map_err(|e| ExportError::Xml(e.to_string()))?;
                let formatted = format_hash_value(*alg, raw, options);
                writer
                    .write_event(Event::Text(BytesText::new(&formatted)))
                    .map_err(|e| ExportError::Xml(e.to_string()))?;
                writer
                    .write_event(Event::End(BytesEnd::new("hash")))
                    .map_err(|e| ExportError::Xml(e.to_string()))?;
            }
        }
        write_xml_elem(&mut writer, "size", &row.size.to_string())?;
        if let Some(ms) = row.modified_ms {
            write_xml_elem(&mut writer, "modified_ms", &ms.to_string())?;
        }
        write_xml_elem(&mut writer, "extension", &row.extension)?;
        write_xml_elem(&mut writer, "path", &row.path)?;
        if let Some(ms) = row.duration_ms {
            write_xml_elem(&mut writer, "duration_ms", &ms.to_string())?;
        }
        if let Some(err) = &row.error {
            write_xml_elem(&mut writer, "error", err)?;
        }
        writer
            .write_event(Event::End(BytesEnd::new("file")))
            .map_err(|e| ExportError::Xml(e.to_string()))?;
    }

    writer
        .write_event(Event::End(BytesEnd::new("rustyHash")))
        .map_err(|e| ExportError::Xml(e.to_string()))?;

    let bytes = writer.into_inner();
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn export_to_file(
    rows: &[ExportRow],
    format: ExportFormat,
    destination: &Path,
    options: &ExportOptions,
) -> Result<usize, ExportError> {
    if rows.is_empty() {
        return Err(ExportError::EmptyRows);
    }
    if rows.len() > MAX_EXPORT_ROWS {
        return Err(ExportError::TooManyRows);
    }
    if destination.as_os_str().is_empty() {
        return Err(ExportError::InvalidDestination);
    }

    let content = match format {
        ExportFormat::Csv => render_csv(rows, options)?,
        ExportFormat::Txt => render_txt(rows, options),
        ExportFormat::Html => render_html(rows, options),
        ExportFormat::Json => render_json(rows, options)?,
        ExportFormat::Xml => render_xml(rows, options)?,
    };

    let mut file = File::create(destination)?;
    // Tambahkan UTF-8 BOM pada CSV agar Excel di Windows membaca Unicode dengan benar.
    if format == ExportFormat::Csv {
        file.write_all(&[0xEF, 0xBB, 0xBF])?;
    }
    file.write_all(content.as_bytes())?;
    file.flush()?;
    Ok(rows.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_row() -> ExportRow {
        let mut hashes = BTreeMap::new();
        hashes.insert(
            Algorithm::Sha256,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".to_string(),
        );
        hashes.insert(Algorithm::Crc32, "cbf43926".to_string());
        ExportRow {
            name: "=cmd|' /C calc'!A0, <script>alert(\"x\")</script> & file.txt".to_string(),
            status: "Done".to_string(),
            identical_group: Some(1),
            match_state: "Match".to_string(),
            hashes,
            size: 1234,
            modified_ms: Some(1_700_000_000_000),
            extension: "txt".to_string(),
            path: r"C:\folder, satu\file & 'dua'.txt".to_string(),
            duration_ms: Some(12),
            error: None,
        }
    }

    fn sample_options() -> ExportOptions {
        ExportOptions {
            algorithms: vec![Algorithm::Sha256, Algorithm::Crc32],
            uppercase_hashes: false,
            crc32_decimal: false,
        }
    }

    #[test]
    fn formula_injection_prefixes_neutralized() {
        assert_eq!(neutralize_formula("=1+1"), "'=1+1");
        assert_eq!(neutralize_formula("+SUM(A1)"), "'+SUM(A1)");
        assert_eq!(neutralize_formula("-10"), "'-10");
        assert_eq!(neutralize_formula("@cmd"), "'@cmd");
        assert_eq!(neutralize_formula("\ttab"), "'\ttab");
        assert_eq!(neutralize_formula("\rcr"), "'\rcr");
        assert_eq!(neutralize_formula("aman.txt"), "aman.txt");
    }

    #[test]
    fn csv_escapes_commas_quotes_and_formulas() {
        let out = render_csv(&[sample_row()], &sample_options()).expect("csv");
        let records: Vec<_> = csv::ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .from_reader(out.as_bytes())
            .records()
            .map(|record| record.expect("csv record"))
            .collect();

        assert_eq!(records[0].get(0), Some("Information"));
        assert_eq!(records[0].get(1), Some("Value"));
        assert!(records
            .iter()
            .all(|record| record.iter().all(str::is_empty) || record.len() == 2));
        assert!(records.iter().any(|record| {
            record.get(0) == Some("File name")
                && record.get(1)
                    == Some("'=cmd|' /C calc'!A0, <script>alert(\"x\")</script> & file.txt")
        }));
    }

    #[test]
    fn csv_writes_each_file_as_vertical_fields() {
        let first = sample_row();
        let mut second = sample_row();
        second.name = "second.txt".to_string();
        let out = render_csv(&[first, second], &sample_options()).expect("csv");
        let records: Vec<_> = csv::ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .from_reader(out.as_bytes())
            .records()
            .map(|record| record.expect("csv record"))
            .collect();

        assert!(records
            .iter()
            .all(|record| record.iter().all(str::is_empty) || record.len() == 2));
        assert!(records.iter().any(|record| {
            record.get(0) == Some("File name") && record.get(1) == Some("second.txt")
        }));
        assert!(records
            .iter()
            .any(|record| record.iter().all(str::is_empty)));
    }

    #[test]
    fn html_escapes_script_tags_and_quotes() {
        let out = render_html(&[sample_row()], &sample_options());
        assert!(!out.contains("<script>"));
        assert!(!out.contains("<table"));
        assert!(out.contains("<html lang=\"en\">"));
        assert!(out.contains("<title>Hash report - rustyHash</title>"));
        assert!(out.contains("<section class=\"file-result\">"));
        assert!(out.contains("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
        assert!(out.contains("&amp; &#39;dua&#39;.txt"));
    }

    #[test]
    fn xml_escapes_special_chars() {
        let out = render_xml(&[sample_row()], &sample_options()).expect("xml");
        assert!(out.contains("&lt;script&gt;"));
        assert!(out.contains("&amp;"));
        assert!(out.contains("algorithm=\"SHA-256\""));
    }

    #[test]
    fn json_roundtrip_and_crc32_decimal() {
        let mut opts = sample_options();
        opts.crc32_decimal = true;
        opts.uppercase_hashes = true;
        let out = render_json(&[sample_row()], &opts).expect("json");
        let parsed: serde_json::Value = serde_json::from_str(&out).expect("parse json");
        assert_eq!(parsed["count"], 1);
        assert_eq!(
            parsed["rows"][0]["hashes"]["CRC32"],
            u32::from_str_radix("cbf43926", 16)
                .expect("crc")
                .to_string()
        );
        assert_eq!(
            parsed["rows"][0]["hashes"]["SHA-256"],
            "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855"
        );
    }

    #[test]
    fn txt_sanitizes_tabs_and_formulas() {
        let mut row = sample_row();
        row.name = "=bad\tname\nline2".to_string();
        let out = render_txt(&[row], &sample_options());
        let lines: Vec<&str> = out.lines().collect();
        assert!(lines.contains(&"File name: '=bad name line2"));
        assert!(lines.contains(
            &"SHA-256: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        ));
        assert!(!out.contains('\t'));
    }
}
