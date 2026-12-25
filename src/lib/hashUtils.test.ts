import { describe, expect, it } from "vitest";
import type { FileRow } from "../types";
import {
  buildCopyText,
  computeIdenticalGroups,
  computeMatchState,
  detectHashInput,
  formatBytes,
  formatHashDisplay,
  hasWeakAlgorithm,
  matchStateLabel,
  middleTruncate,
  statusLabel,
} from "./hashUtils";

function makeRow(overrides: Partial<FileRow>): FileRow {
  return {
    rowId: 1,
    jobId: 1,
    name: "sample.bin",
    extension: "bin",
    path: "C:\\test\\sample.bin",
    size: 10,
    modifiedMs: 1_700_000_000_000,
    status: "done",
    bytesDone: 10,
    hashes: {},
    durationMs: 5,
    errorCode: null,
    errorMessage: null,
    ...overrides,
  };
}

describe("detectHashInput", () => {
  it("mengenali seluruh panjang algoritma standar", () => {
    expect(detectHashInput("cbf43926").algorithm).toBe("crc32");
    expect(detectHashInput("d41d8cd98f00b204e9800998ecf8427e").algorithm).toBe("md5");
    expect(
      detectHashInput("da39a3ee5e6b4b0d3255bfef95601890afd80709").algorithm,
    ).toBe("sha1");
    expect(
      detectHashInput(
        "E3B0C442 98FC1C14 9AFBF4C8 996FB924 27AE41E4 649B934C A495991B 7852B855",
      ),
    ).toMatchObject({
      algorithm: "sha256",
      valid: true,
      normalized:
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    });
    expect(detectHashInput("a".repeat(96)).algorithm).toBe("sha384");
    expect(detectHashInput("a".repeat(128)).algorithm).toBe("sha512");
  });

  it("menolak string kosong, non-hex, dan panjang tidak dikenal", () => {
    expect(detectHashInput("")).toMatchObject({ valid: false, algorithm: null });
    expect(detectHashInput("   \n\t  ")).toMatchObject({ valid: false, algorithm: null });
    expect(detectHashInput("zzzzzzzz")).toMatchObject({
      valid: false,
      algorithm: null,
      reason: "Only hexadecimal characters (0-9, a-f) are allowed.",
    });
    expect(detectHashInput("abcd1234abcd")).toMatchObject({
      valid: false,
      algorithm: null,
      reason:
        "Hash length not recognized: 12 characters. Expected 8, 32, 40, 64, 96, or 128.",
    });
  });
});

describe("English labels", () => {
  it("uses English for row and comparison statuses", () => {
    expect(statusLabel(makeRow({ status: "queued" }))).toBe("Queued");
    expect(statusLabel(makeRow({ status: "hashing" }))).toBe("Hashing");
    expect(statusLabel(makeRow({ status: "done" }))).toBe("Done");
    expect(statusLabel(makeRow({ status: "error" }))).toBe("Error");
    expect(matchStateLabel("match")).toBe("Match");
    expect(matchStateLabel("mismatch")).toBe("Mismatch");
  });
});

describe("computeMatchState", () => {
  it("file kosong tidak dianggap cocok dengan input clipboard kosong", () => {
    const emptyRow = makeRow({
      size: 0,
      bytesDone: 0,
      hashes: {
        sha256:
          "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      },
    });
    expect(computeMatchState(emptyRow, detectHashInput(""))).toBe("none");
    expect(computeMatchState(emptyRow, detectHashInput("bukan hash"))).toBe("none");
  });

  it("mendeteksi cocok dan tidak cocok secara case-insensitive", () => {
    const row = makeRow({
      hashes: {
        sha256:
          "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      },
    });
    const same = detectHashInput(
      "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD",
    );
    const diff = detectHashInput("0".repeat(64));
    expect(computeMatchState(row, same)).toBe("match");
    expect(computeMatchState(row, diff)).toBe("mismatch");
  });
});

describe("computeIdenticalGroups", () => {
  it("tetap bekerja walau hanya sebagian algoritma yang aktif", () => {
    const r1 = makeRow({ rowId: 1, hashes: { crc32: "cbf43926" } });
    const r2 = makeRow({ rowId: 2, hashes: { crc32: "cbf43926" } });
    const r3 = makeRow({ rowId: 3, hashes: { crc32: "11111111" } });
    const r4 = makeRow({ rowId: 4, status: "error", hashes: { crc32: "cbf43926" } });

    const groups = computeIdenticalGroups([r1, r2, r3, r4], ["crc32"]);
    expect(groups.get(1)).toBe(1);
    expect(groups.get(2)).toBe(1);
    expect(groups.get(3)).toBeUndefined();
    expect(groups.get(4)).toBeUndefined();
  });

  it("memisahkan beberapa grup berbeda", () => {
    const rows = [
      makeRow({ rowId: 10, hashes: { md5: "a".repeat(32) } }),
      makeRow({ rowId: 11, hashes: { md5: "b".repeat(32) } }),
      makeRow({ rowId: 12, hashes: { md5: "a".repeat(32) } }),
      makeRow({ rowId: 13, hashes: { md5: "b".repeat(32) } }),
    ];
    const groups = computeIdenticalGroups(rows, ["md5"]);
    expect(groups.get(10)).toBe(groups.get(12));
    expect(groups.get(11)).toBe(groups.get(13));
    expect(groups.get(10)).not.toBe(groups.get(11));
  });
});

describe("formatting dan salin", () => {
  it("memformat CRC32 desimal dan huruf besar", () => {
    expect(formatHashDisplay("crc32", "cbf43926", false, true)).toBe(
      String(0xcbf43926 >>> 0),
    );
    expect(formatHashDisplay("sha256", "abcdef", true, false)).toBe("ABCDEF");
  });

  it("middleTruncate memotong di tengah tanpa menghilangkan awal dan akhir", () => {
    const full = "0123456789abcdef0123456789abcdef";
    const truncated = middleTruncate(full, 15);
    expect(truncated.length).toBe(15);
    expect(truncated.startsWith("0123456")).toBe(true);
    expect(truncated.endsWith("9abcdef")).toBe(true);
    expect(truncated.includes("…")).toBe(true);
  });

  it("salin selalu memakai nilai hash penuh, bukan hasil potong", () => {
    const full =
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    const row = makeRow({ rowId: 1, hashes: { sha256: full } });
    const copied = buildCopyText(
      [row],
      "sha256",
      ["sha256"],
      new Map(),
      new Map(),
      false,
      false,
    );
    expect(copied).toBe(full);
  });

  it("hasWeakAlgorithm mendeteksi MD5, SHA-1, dan CRC32", () => {
    expect(hasWeakAlgorithm(["sha256"])).toBe(false);
    expect(hasWeakAlgorithm(["sha256", "sha512"])).toBe(false);
    expect(hasWeakAlgorithm(["sha256", "md5"])).toBe(true);
    expect(hasWeakAlgorithm(["sha1"])).toBe(true);
    expect(hasWeakAlgorithm(["crc32"])).toBe(true);
  });

  it("formatBytes memformat ukuran secara ringkas", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
