package com.sap.hanasupportinfo;

import java.io.*;
import java.nio.*;
import java.nio.channels.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

/**
 * Thread-safe cache of indexed trace files.
 * Small files (≤ MMAP_THRESHOLD): loaded as byte[] in JVM heap (original path).
 * Large files (>  MMAP_THRESHOLD): memory-mapped via MappedByteBuffer — OS manages
 *   physical pages, no large heap allocation.
 * To revert to byte-array-only: set MMAP_THRESHOLD = Long.MAX_VALUE and rebuild.
 */
public class TraceIndex {

    private static final ConcurrentHashMap<String, TraceFile> CACHE = new ConcurrentHashMap<>();

    /** Files larger than this use MappedByteBuffer instead of a heap byte[]. */
    private static final long MMAP_THRESHOLD = 50L * 1024 * 1024; // 50 MB

    private static class TraceFile {
        // Exactly one of (content, mapped) is non-null:
        final byte[]           content; // ≤ MMAP_THRESHOLD: heap array (original path)
        final MappedByteBuffer mapped;  // >  MMAP_THRESHOLD: OS-managed mapping
        final FileChannel      channel; // kept open for mapped files; null for byte-array files
        final int[]            offsets; // byte offset of each line start

        TraceFile(byte[] content, int[] offsets) {
            this.content = content; this.mapped = null; this.channel = null;
            this.offsets = offsets;
        }
        TraceFile(MappedByteBuffer mapped, FileChannel channel, int[] offsets) {
            this.content = null; this.mapped = mapped; this.channel = channel;
            this.offsets = offsets;
        }
        int length() { return content != null ? content.length : mapped.capacity(); }
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /** Index a file and return {lineCount, fileSize, firstTs, lastTs}. */
    public static Map<String, Object> open(String path) throws IOException {
        File f = new File(path);
        TraceFile tf = (f.length() > MMAP_THRESHOLD) ? openMapped(path) : openBytes(path);
        CACHE.put(path, tf);

        String firstTs = null, lastTs = null;
        for (int i = 0; i < tf.offsets.length; i++) {
            String ts = getLineTs(tf, i);
            if (ts != null) { firstTs = ts; break; }
        }
        for (int i = tf.offsets.length - 1; i >= 0; i--) {
            String ts = getLineTs(tf, i);
            if (ts != null) { lastTs = ts; break; }
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("lineCount", (long) tf.offsets.length);
        result.put("fileSize",  (long) tf.length());
        result.put("firstTs",  firstTs);
        result.put("lastTs",   lastTs);
        return result;
    }

    /** Fetch lines [from .. from+count). */
    public static List<String> getLines(String path, int from, int count) throws IllegalStateException {
        TraceFile tf = getOrThrow(path);
        int end = Math.min(from + count, tf.offsets.length);
        List<String> result = new ArrayList<>(end - from);
        for (int i = from; i < end; i++) result.add(extractLine(tf, i));
        return result;
    }

    /** Fetch lines at specific (original) indices. */
    public static List<String> getLinesAt(String path, List<Long> indices) throws IllegalStateException {
        TraceFile tf = getOrThrow(path);
        List<String> result = new ArrayList<>(indices.size());
        for (Long idx : indices) result.add(extractLine(tf, idx.intValue()));
        return result;
    }

    /**
     * Case-insensitive search: return original line indices where ANY term matches.
     * Byte-level ASCII lowercasing.
     */
    public static List<Long> search(String path, List<String> terms) throws IllegalStateException {
        TraceFile tf = getOrThrow(path);
        List<byte[]> lowerTerms = new ArrayList<>();
        for (String t : terms) {
            String lt = t.toLowerCase(Locale.ROOT);
            if (!lt.isEmpty()) lowerTerms.add(lt.getBytes(StandardCharsets.UTF_8));
        }
        if (lowerTerms.isEmpty()) return Collections.emptyList();

        List<Long> matches = new ArrayList<>();
        int fileLen = tf.length();
        for (int i = 0; i < tf.offsets.length; i++) {
            int start = tf.offsets[i];
            int end   = (i + 1 < tf.offsets.length) ? tf.offsets[i + 1] : fileLen;
            if (tf.content != null) {
                // Original efficient path: slice directly from heap array
                if (lineMatchesAny(tf.content, start, end, lowerTerms)) matches.add((long) i);
            } else {
                // Mapped path: build lowercase line copy from buffer
                int len = end - start;
                byte[] lower = new byte[len];
                for (int k = 0; k < len; k++) {
                    byte b = tf.mapped.get(start + k);
                    lower[k] = (b >= 'A' && b <= 'Z') ? (byte)(b | 0x20) : b;
                }
                if (lineMatchesAny(lower, 0, len, lowerTerms)) matches.add((long) i);
            }
        }
        return matches;
    }

    /**
     * Return original line indices whose timestamp falls within [fromTs, toTs].
     * Lines without a timestamp inherit visibility from the most recent timestamped line above.
     */
    public static List<Long> searchTimeRange(String path, String fromTs, String toTs)
            throws IllegalStateException {
        TraceFile tf = getOrThrow(path);
        byte[] from = (fromTs != null) ? fromTs.getBytes(StandardCharsets.UTF_8) : null;
        byte[] to   = (toTs   != null) ? toTs  .getBytes(StandardCharsets.UTF_8) : null;

        boolean lastVisible = (from == null);
        List<Long> matches = new ArrayList<>();

        for (int i = 0; i < tf.offsets.length; i++) {
            byte[] ts = getLineTsBytes(tf, i);
            if (ts != null) {
                boolean inRange = (from == null || compareTs(ts, from) >= 0)
                               && (to   == null || compareTs(ts, to)   <= 0);
                lastVisible = inRange;
            }
            if (lastVisible) matches.add((long) i);
        }
        return matches;
    }

    /** Remove a file from the index cache. */
    public static void close(String path) {
        TraceFile tf = CACHE.remove(path);
        if (tf != null && tf.channel != null) {
            try { tf.channel.close(); } catch (IOException ignored) {}
        }
    }

    // ── Open helpers ──────────────────────────────────────────────────────────

    /** Original byte-array path — unchanged logic. */
    private static TraceFile openBytes(String path) throws IOException {
        byte[] bytes = readAllBytes(path);
        return new TraceFile(bytes, buildOffsets(bytes));
    }

    /** MappedByteBuffer path for large files — no heap copy of file content. */
    private static TraceFile openMapped(String path) throws IOException {
        FileChannel channel = FileChannel.open(Paths.get(path), StandardOpenOption.READ);
        long size = channel.size();
        if (size > Integer.MAX_VALUE) {   // > 2 GB: MappedByteBuffer capacity is int-limited
            channel.close();
            return openBytes(path);
        }
        MappedByteBuffer buf = channel.map(FileChannel.MapMode.READ_ONLY, 0, size);
        return new TraceFile(buf, channel, buildOffsetsMapped(buf));
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    private static TraceFile getOrThrow(String path) {
        TraceFile tf = CACHE.get(path);
        if (tf == null) throw new IllegalStateException("File not indexed: " + path);
        return tf;
    }

    private static byte[] readAllBytes(String path) throws IOException {
        try (FileInputStream fis = new FileInputStream(path);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = fis.read(buf)) != -1) bos.write(buf, 0, n);
            return bos.toByteArray();
        }
    }

    private static int[] buildOffsets(byte[] bytes) {
        int count = 1;
        for (int i = 0; i < bytes.length; i++) {
            if (bytes[i] == '\n' && i + 1 < bytes.length) count++;
        }
        int[] offsets = new int[count];
        offsets[0] = 0;
        int idx = 1;
        for (int i = 0; i < bytes.length; i++) {
            if (bytes[i] == '\n' && i + 1 < bytes.length) offsets[idx++] = i + 1;
        }
        return offsets;
    }

    private static int[] buildOffsetsMapped(MappedByteBuffer buf) {
        int len = buf.capacity();
        int count = 1;
        for (int i = 0; i < len; i++) {
            if (buf.get(i) == '\n' && i + 1 < len) count++;
        }
        int[] offsets = new int[count];
        offsets[0] = 0;
        int idx = 1;
        for (int i = 0; i < len; i++) {
            if (buf.get(i) == '\n' && i + 1 < len) offsets[idx++] = i + 1;
        }
        return offsets;
    }

    private static String extractLine(TraceFile tf, int idx) {
        if (idx < 0 || idx >= tf.offsets.length) return "";
        int start = tf.offsets[idx];
        int end   = (idx + 1 < tf.offsets.length) ? tf.offsets[idx + 1] : tf.length();
        if (tf.content != null) {
            if (end > start && tf.content[end - 1] == '\n') end--;
            if (end > start && tf.content[end - 1] == '\r') end--;
            return new String(tf.content, start, end - start, StandardCharsets.UTF_8);
        } else {
            if (end > start && tf.mapped.get(end - 1) == '\n') end--;
            if (end > start && tf.mapped.get(end - 1) == '\r') end--;
            byte[] bytes = new byte[end - start];
            for (int i = 0; i < bytes.length; i++) bytes[i] = tf.mapped.get(start + i);
            return new String(bytes, StandardCharsets.UTF_8);
        }
    }

    private static String getLineTs(TraceFile tf, int idx) {
        byte[] ts = getLineTsBytes(tf, idx);
        return ts != null ? new String(ts, StandardCharsets.UTF_8) : null;
    }

    private static byte[] getLineTsBytes(TraceFile tf, int idx) {
        if (idx >= tf.offsets.length) return null;
        int start = tf.offsets[idx];
        int limit = Math.min(start + 200, tf.length());
        int len   = limit - start;
        if (len <= 0) return null;
        if (tf.content != null) {
            return extractTimestamp(tf.content, start, limit);
        } else {
            byte[] tmp = new byte[len];
            for (int i = 0; i < len; i++) tmp[i] = tf.mapped.get(start + i);
            return extractTimestamp(tmp, 0, len);
        }
    }

    /** Scan bytes[start..limit) for a YYYY-MM-DD[T ]HH:MM:SS pattern. */
    private static byte[] extractTimestamp(byte[] b, int start, int limit) {
        for (int i = start; i <= limit - 19; i++) {
            if (isTimestampAt(b, i)) {
                byte[] ts = new byte[19];
                System.arraycopy(b, i, ts, 0, 19);
                if (ts[10] == ' ') ts[10] = 'T';
                return ts;
            }
        }
        return null;
    }

    private static boolean isTimestampAt(byte[] b, int i) {
        return b.length >= i + 19
            && isDigit(b[i])   && isDigit(b[i+1]) && isDigit(b[i+2]) && isDigit(b[i+3])
            && b[i+4]  == '-'
            && isDigit(b[i+5]) && isDigit(b[i+6])
            && b[i+7]  == '-'
            && isDigit(b[i+8]) && isDigit(b[i+9])
            && (b[i+10] == ' ' || b[i+10] == 'T')
            && isDigit(b[i+11]) && isDigit(b[i+12])
            && b[i+13] == ':'
            && isDigit(b[i+14]) && isDigit(b[i+15])
            && b[i+16] == ':'
            && isDigit(b[i+17]) && isDigit(b[i+18]);
    }

    private static boolean isDigit(byte b) { return b >= '0' && b <= '9'; }

    /** Lexicographic comparison of two 19-byte normalized timestamp arrays. */
    private static int compareTs(byte[] a, byte[] b) {
        for (int i = 0; i < 19; i++) {
            int diff = (a[i] & 0xFF) - (b[i] & 0xFF);
            if (diff != 0) return diff;
        }
        return 0;
    }

    /** Returns true if any term matches within bytes[start..end) (case-insensitive ASCII). */
    private static boolean lineMatchesAny(byte[] content, int start, int end, List<byte[]> terms) {
        int len = end - start;
        if (len <= 0) return false;
        byte[] lower = new byte[len];
        for (int i = 0; i < len; i++) {
            byte b = content[start + i];
            lower[i] = (b >= 'A' && b <= 'Z') ? (byte)(b | 0x20) : b;
        }
        for (byte[] term : terms) {
            if (term.length > len) continue;
            outer:
            for (int i = 0; i <= len - term.length; i++) {
                for (int j = 0; j < term.length; j++) {
                    if (lower[i + j] != term[j]) continue outer;
                }
                return true;
            }
        }
        return false;
    }
}
