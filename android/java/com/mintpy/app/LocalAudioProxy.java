package com.mintpy.app;

import android.content.ContentResolver;
import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.net.Uri;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

public class LocalAudioProxy {
    private static volatile LocalAudioProxy instance;

    private static final class StreamEntry {
        final String url;
        final String userAgent;
        final String mimeType;

        StreamEntry(String url, String userAgent, String mimeType) {
            this.url = url;
            this.userAgent = userAgent;
            this.mimeType = mimeType;
        }
    }

    private static final class LocalEntry {
        final File file;
        final Uri contentUri;
        final String mimeType;

        LocalEntry(File file, Uri contentUri, String mimeType) {
            this.file = file;
            this.contentUri = contentUri;
            this.mimeType = mimeType;
        }
    }

    private final ConcurrentHashMap<String, StreamEntry> entries = new ConcurrentHashMap<>();
    private final ConcurrentLinkedQueue<String> order = new ConcurrentLinkedQueue<>();
    private final ConcurrentHashMap<String, LocalEntry> localEntries = new ConcurrentHashMap<>();
    private final AtomicLong seq = new AtomicLong(0);
    private final AtomicInteger activeClients = new AtomicInteger(0);
    private final SecureRandom rng = new SecureRandom();
    private final ExecutorService clientPool = Executors.newCachedThreadPool();
    private final String proxyToken;

    private volatile Context appContext;
    private ServerSocket serverSocket;
    private volatile int port = -1;

    private LocalAudioProxy() {
        byte[] rnd = new byte[16];
        rng.nextBytes(rnd);
        StringBuilder sb = new StringBuilder(32);
        for (byte b : rnd) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        this.proxyToken = sb.toString();
    }

    public static synchronized LocalAudioProxy getInstance() {
        if (instance == null) {
            instance = new LocalAudioProxy();
        }
        return instance;
    }

    public void initContext(Context ctx) {
        if (ctx != null) {
            this.appContext = ctx.getApplicationContext();
        }
    }

    public static boolean isSafeExternalHttpUrl(String urlStr) {
        if (urlStr == null) return false;
        try {
            URL u = new URL(urlStr);
            String proto = u.getProtocol();
            if (!"https".equalsIgnoreCase(proto) && !"http".equalsIgnoreCase(proto)) {
                return false;
            }
            String host = u.getHost();
            if (host == null || host.isEmpty()) return false;
            String low = host.toLowerCase(Locale.US);
            if (low.startsWith("[") && low.endsWith("]") && low.length() > 2) {
                low = low.substring(1, low.length() - 1);
            }
            if ("localhost".equals(low) || low.endsWith(".local") || low.endsWith(".internal") ||
                low.startsWith("127.") || low.startsWith("10.") || low.startsWith("192.168.") ||
                low.startsWith("169.254.") || low.startsWith("0.") || "::1".equals(low)) {
                return false;
            }
            if (low.matches("^172\\.(1[6-9]|2\\d|3[0-1])\\..*")) {
                return false;
            }
            boolean isIpLiteral = low.matches("^\\d+\\.\\d+\\.\\d+\\.\\d+$") || low.indexOf(':') >= 0;
            InetAddress addr = InetAddress.getByName(low);
            if (addr.isLoopbackAddress() || addr.isLinkLocalAddress() || addr.isAnyLocalAddress()) {
                return false;
            }
            // Reject site-local private targets for literal IPs, while allowing fake-IP TUN DNS (10.x/198.18.x) for public domains
            if (isIpLiteral && addr.isSiteLocalAddress()) {
                return false;
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null || a.length() != b.length()) return false;
        int diff = 0;
        for (int i = 0; i < a.length(); i++) {
            diff |= a.charAt(i) ^ b.charAt(i);
        }
        return diff == 0;
    }

    public synchronized int ensureStarted() {
        if (serverSocket != null && !serverSocket.isClosed() && port > 0) {
            return port;
        }
        try {
            serverSocket = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
            port = serverSocket.getLocalPort();
            final ServerSocket ss = serverSocket;
            Thread acceptThread = new Thread(() -> {
                while (!ss.isClosed()) {
                    try {
                        final Socket client = ss.accept();
                        if (activeClients.get() >= 28) {
                            try { client.close(); } catch (Exception ignored) {}
                            continue;
                        }
                        activeClients.incrementAndGet();
                        clientPool.execute(() -> {
                            try {
                                handleClient(client);
                            } finally {
                                activeClients.decrementAndGet();
                            }
                        });
                    } catch (IOException e) {
                        if (ss.isClosed()) break;
                    }
                }
            }, "mintpy-audio-proxy");
            acceptThread.setDaemon(true);
            acceptThread.start();
            return port;
        } catch (IOException e) {
            port = -1;
            return -1;
        }
    }

    public String registerStream(String url, String userAgent, String mimeType) {
        if (url == null || url.trim().isEmpty()) return null;
        String trimmed = url.trim();
        if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) return null;
        int p = ensureStarted();
        if (p <= 0) return null;

        while (entries.size() >= 80) {
            String oldest = order.poll();
            if (oldest == null) break;
            entries.remove(oldest);
        }

        String id = Long.toHexString(seq.incrementAndGet()) + "_" + Long.toHexString(rng.nextLong() & 0x7FFFFFFFFFFFFFFFL);
        entries.put(id, new StreamEntry(trimmed, userAgent, mimeType));
        order.add(id);
        return "http://127.0.0.1:" + p + "/stream?id=" + id + "&t=" + proxyToken;
    }

    public String registerLocalFile(String key, File file, String mimeType) {
        if (key == null || file == null || !file.isFile()) return null;
        int p = ensureStarted();
        if (p <= 0) return null;
        localEntries.put(key, new LocalEntry(file, null, mimeType != null ? mimeType : "audio/mp4"));
        return "http://127.0.0.1:" + p + "/local?id=" + Uri.encode(key) + "&t=" + proxyToken;
    }

    public String registerContentUri(String key, Uri uri, String mimeType) {
        if (key == null || uri == null || !"content".equalsIgnoreCase(uri.getScheme())) return null;
        int p = ensureStarted();
        if (p <= 0) return null;
        localEntries.put(key, new LocalEntry(null, uri, mimeType != null ? mimeType : "audio/mpeg"));
        return "http://127.0.0.1:" + p + "/local?id=" + Uri.encode(key) + "&t=" + proxyToken;
    }

    private void handleClient(Socket client) {
        HttpURLConnection conn = null;
        try {
            client.setSoTimeout(45000);
            client.setTcpNoDelay(true);
            BufferedReader reader = new BufferedReader(new InputStreamReader(client.getInputStream(), StandardCharsets.US_ASCII));
            OutputStream out = client.getOutputStream();

            String requestLine = reader.readLine();
            if (requestLine == null || requestLine.trim().isEmpty()) return;

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase(Locale.US);
            String fullPath = parts[1];

            String rangeHeader = null;
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.isEmpty()) break;
                int colon = line.indexOf(':');
                if (colon > 0) {
                    String name = line.substring(0, colon).trim();
                    if ("Range".equalsIgnoreCase(name)) {
                        rangeHeader = line.substring(colon + 1).trim();
                    }
                }
            }

            if ("OPTIONS".equals(method)) {
                String cors = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nConnection: close\r\n\r\n";
                out.write(cors.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }

            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                writeSimpleStatus(out, 405, "Method Not Allowed");
                return;
            }

            String pathOnly = fullPath;
            String query = "";
            int qIdx = fullPath.indexOf('?');
            if (qIdx >= 0) {
                pathOnly = fullPath.substring(0, qIdx);
                query = fullPath.substring(qIdx + 1);
            }

            String id = null;
            String tok = null;
            if (!query.isEmpty()) {
                for (String kv : query.split("&")) {
                    int eq = kv.indexOf('=');
                    if (eq > 0) {
                        String k = URLDecoder.decode(kv.substring(0, eq), "UTF-8");
                        String v = URLDecoder.decode(kv.substring(eq + 1), "UTF-8");
                        if ("id".equals(k)) id = v;
                        else if ("t".equals(k)) tok = v;
                    }
                }
            }

            if (!constantTimeEquals(tok, proxyToken)) {
                writeSimpleStatus(out, 403, "Forbidden");
                return;
            }

            if ("/local".equals(pathOnly) && id != null) {
                serveLocalEntry(out, method, localEntries.get(id), rangeHeader);
                return;
            }

            StreamEntry entry = ("/stream".equals(pathOnly) && id != null) ? entries.get(id) : null;
            if (entry == null) {
                writeSimpleStatus(out, 404, "Not Found");
                return;
            }

            String currentUrl = entry.url;
            boolean syntheticRange = (rangeHeader == null || rangeHeader.trim().isEmpty());
            String upstreamRange = syntheticRange ? "bytes=0-" : rangeHeader.trim();
            int code = -1;
            for (int hop = 0; hop < 5; hop++) {
                if (!isSafeExternalHttpUrl(currentUrl)) {
                    writeSimpleStatus(out, 403, "Blocked Upstream Host");
                    return;
                }
                URL url = new URL(currentUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod(method);
                conn.setConnectTimeout(12000);
                conn.setReadTimeout(45000);
                String ua = (entry.userAgent != null && !entry.userAgent.trim().isEmpty())
                    ? entry.userAgent
                    : "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
                conn.setRequestProperty("User-Agent", ua);
                conn.setRequestProperty("Accept", "*/*");
                conn.setRequestProperty("Accept-Encoding", "identity");
                conn.setRequestProperty("Range", upstreamRange);

                code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (location == null || location.trim().isEmpty()) break;
                    currentUrl = new URL(url, location).toString();
                    continue;
                }
                break;
            }

            if (conn == null || code <= 0) {
                writeSimpleStatus(out, 502, "Bad Gateway");
                return;
            }

            int outCode = (syntheticRange && code == 206) ? 200 : code;
            String outReason = (outCode == 200)
                ? "OK"
                : ((conn.getResponseMessage() != null && !conn.getResponseMessage().trim().isEmpty())
                    ? conn.getResponseMessage()
                    : (outCode == 206 ? "Partial Content" : "OK"));
            String contentType = conn.getContentType();
            if (contentType == null || contentType.trim().isEmpty()) {
                contentType = (entry.mimeType != null && !entry.mimeType.trim().isEmpty())
                    ? entry.mimeType
                    : "audio/mp4";
            }
            String contentLength = conn.getHeaderField("Content-Length");
            String contentRange = conn.getHeaderField("Content-Range");

            StringBuilder headers = new StringBuilder();
            headers.append("HTTP/1.1 ").append(outCode).append(" ").append(outReason).append("\r\n");
            headers.append("Content-Type: ").append(contentType).append("\r\n");
            headers.append("Accept-Ranges: bytes\r\n");
            if (contentLength != null && !contentLength.trim().isEmpty()) {
                headers.append("Content-Length: ").append(contentLength.trim()).append("\r\n");
            }
            if (!syntheticRange && contentRange != null && !contentRange.trim().isEmpty()) {
                headers.append("Content-Range: ").append(contentRange.trim()).append("\r\n");
            }
            headers.append("Access-Control-Allow-Origin: *\r\n");
            headers.append("Cache-Control: no-store\r\n");
            headers.append("Connection: close\r\n\r\n");

            out.write(headers.toString().getBytes(StandardCharsets.US_ASCII));
            out.flush();

            if (!"HEAD".equals(method) && code >= 200 && code < 400) {
                try (InputStream in = conn.getInputStream()) {
                    byte[] buf = new byte[32768];
                    long written = 0;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                        written += n;
                        if (written <= 131072) {
                            out.flush();
                        }
                    }
                    out.flush();
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
            try { client.close(); } catch (Exception ignored) {}
        }
    }

    private void serveLocalEntry(OutputStream out, String method, LocalEntry local, String rangeHeader) throws IOException {
        if (local == null) {
            writeSimpleStatus(out, 404, "Not Found");
            return;
        }
        if (local.file != null) {
            if (!local.file.isFile()) {
                writeSimpleStatus(out, 404, "File Missing");
                return;
            }
            long total = local.file.length();
            long[] bounds = parseRangeBounds(rangeHeader, total);
            if (bounds == null) {
                writeSimpleStatus(out, 416, "Range Not Satisfiable");
                return;
            }
            boolean isPartial = (bounds[2] == 1L);
            long start = bounds[0];
            long end = bounds[1];
            long len = (total > 0 && end >= start) ? (end - start + 1L) : 0L;

            writeRangeHeaders(out, isPartial, local.mimeType, start, end, len, total);
            if (!"HEAD".equals(method) && len > 0) {
                try (RandomAccessFile raf = new RandomAccessFile(local.file, "r")) {
                    raf.seek(start);
                    byte[] buf = new byte[32768];
                    long rem = len;
                    while (rem > 0) {
                        int r = raf.read(buf, 0, (int) Math.min(buf.length, rem));
                        if (r <= 0) break;
                        out.write(buf, 0, r);
                        rem -= r;
                    }
                    out.flush();
                }
            }
            return;
        }

        if (local.contentUri != null && appContext != null) {
            ContentResolver cr = appContext.getContentResolver();
            try (AssetFileDescriptor afd = cr.openAssetFileDescriptor(local.contentUri, "r")) {
                if (afd == null) {
                    writeSimpleStatus(out, 404, "Content Missing");
                    return;
                }
                long total = afd.getLength();
                if (total > 0) {
                    long[] bounds = parseRangeBounds(rangeHeader, total);
                    if (bounds == null) {
                        writeSimpleStatus(out, 416, "Range Not Satisfiable");
                        return;
                    }
                    boolean isPartial = (bounds[2] == 1L);
                    long start = bounds[0];
                    long end = bounds[1];
                    long len = end - start + 1L;
                    writeRangeHeaders(out, isPartial, local.mimeType, start, end, len, total);
                    if (!"HEAD".equals(method) && len > 0) {
                        try (FileInputStream fis = afd.createInputStream()) {
                            fis.getChannel().position(afd.getStartOffset() + start);
                            byte[] buf = new byte[32768];
                            long rem = len;
                            while (rem > 0) {
                                int r = fis.read(buf, 0, (int) Math.min(buf.length, rem));
                                if (r <= 0) break;
                                out.write(buf, 0, r);
                                rem -= r;
                            }
                            out.flush();
                        }
                    }
                } else {
                    String hdr = "HTTP/1.1 200 OK\r\nContent-Type: " + local.mimeType + "\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n";
                    out.write(hdr.getBytes(StandardCharsets.US_ASCII));
                    if (!"HEAD".equals(method)) {
                        try (InputStream fis = afd.createInputStream()) {
                            byte[] buf = new byte[32768];
                            int r;
                            while ((r = fis.read(buf)) != -1) out.write(buf, 0, r);
                        }
                    }
                    out.flush();
                }
                return;
            } catch (Exception e) {
                writeSimpleStatus(out, 404, "Content Read Error");
                return;
            }
        }
        writeSimpleStatus(out, 404, "Not Found");
    }

    private long[] parseRangeBounds(String rangeHeader, long total) {
        long start = 0L;
        long end = total > 0 ? total - 1L : 0L;
        long isPartial = 0L;
        if (rangeHeader != null && rangeHeader.startsWith("bytes=") && total > 0) {
            String spec = rangeHeader.substring(6).trim();
            int dash = spec.indexOf('-');
            if (dash >= 0) {
                try {
                    String s1 = spec.substring(0, dash).trim();
                    String s2 = spec.substring(dash + 1).trim();
                    if (!s1.isEmpty()) start = Long.parseLong(s1);
                    if (!s2.isEmpty()) end = Long.parseLong(s2);
                    isPartial = 1L;
                } catch (Exception ignored) {}
            }
        }
        if (total > 0 && start >= total) return null;
        if (total > 0 && end >= total) end = total - 1L;
        return new long[]{start, end, isPartial};
    }

    private void writeRangeHeaders(OutputStream out, boolean isPartial, String mime, long start, long end, long len, long total) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append(isPartial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
        sb.append("Content-Type: ").append(mime != null ? mime : "audio/mp4").append("\r\n");
        sb.append("Accept-Ranges: bytes\r\n");
        sb.append("Content-Length: ").append(len).append("\r\n");
        if (isPartial && total > 0) {
            sb.append("Content-Range: bytes ").append(start).append("-").append(end).append("/").append(total).append("\r\n");
        }
        sb.append("Access-Control-Allow-Origin: *\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    private void writeSimpleStatus(OutputStream out, int code, String reason) throws IOException {
        String resp = "HTTP/1.1 " + code + " " + reason + "\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
        out.write(resp.getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }
}
