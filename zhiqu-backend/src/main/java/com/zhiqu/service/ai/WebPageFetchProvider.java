package com.zhiqu.service.ai;

import com.zhiqu.common.BusinessException;
import org.jsoup.Connection;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.time.LocalDateTime;
import java.util.Locale;

@Service
public class WebPageFetchProvider {
    private static final int MAX_REDIRECTS = 3;

    private final int timeoutMs;
    private final int maxContentChars;
    private final boolean blockPrivateNetwork;

    public WebPageFetchProvider(@Value("${app.ai.web-fetch.timeout-ms:8000}") int timeoutMs,
                                @Value("${app.ai.web-fetch.max-content-chars:3500}") int maxContentChars,
                                @Value("${app.ai.web-fetch.block-private-network:true}") boolean blockPrivateNetwork) {
        this.timeoutMs = Math.max(2000, Math.min(timeoutMs, 20000));
        this.maxContentChars = Math.max(800, Math.min(maxContentChars, 12000));
        this.blockPrivateNetwork = blockPrivateNetwork;
    }

    public WebSearchProvider.SearchResult fetch(String url) {
        String normalized = normalizeUrl(url);
        try {
            Connection.Response response = fetchResponse(normalized);
            normalized = response.url() == null ? normalized : response.url().toString();
            String contentType = response.contentType() == null ? "" : response.contentType().toLowerCase(Locale.ROOT);
            String title;
            String text;
            if (contentType.contains("html") || response.body().contains("<html")) {
                Document document = response.parse();
                document.select("script,style,noscript,svg,canvas,nav,header,footer,aside,form,iframe").remove();
                title = clean(document.title());
                Element article = document.selectFirst("article, main, [role=main], .content, #content");
                text = clean((article == null ? document.body() : article).text());
            } else {
                title = normalized;
                text = clean(response.body());
            }
            if (title.isBlank()) {
                title = normalized;
            }
            if (text.isBlank()) {
                return new WebSearchProvider.SearchResult(title, normalized, "网页正文为空或无法提取。", "WEB_FETCH", "EMPTY");
            }
            return new WebSearchProvider.SearchResult(title, normalized, limit(text, maxContentChars), "WEB_FETCH", "OK");
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            return new WebSearchProvider.SearchResult(normalized, normalized, "抓取失败：" + safeMessage(e), "WEB_FETCH", "FAILED");
        }
    }

    private Connection.Response fetchResponse(String initialUrl) throws Exception {
        String current = initialUrl;
        for (int redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
            // 校验放在真正发请求的这一层：normalizeUrl 里那次挡不住连接层重新解析（DNS rebinding），
            // 而且重定向的每一跳都要重新问一遍（第三百零一轮 G1）。
            assertConnectTarget(current);
            Connection.Response response = Jsoup.connect(current)
                    .userAgent("ZhiquResearchBot/1.0")
                    .timeout(timeoutMs)
                    .maxBodySize(1024 * 1024)
                    .followRedirects(false)
                    .ignoreContentType(true)
                    .execute();
            int statusCode = response.statusCode();
            String location = response.header("Location");
            if (statusCode >= 300 && statusCode < 400 && location != null && !location.isBlank()) {
                if (redirect == MAX_REDIRECTS) {
                    throw new BusinessException("网页跳转次数过多");
                }
                current = normalizeUrl(URI.create(current).resolve(location.trim()).toString());
                continue;
            }
            return response;
        }
        throw new BusinessException("网页跳转次数过多");
    }

    private String normalizeUrl(String raw) {
        String value = raw == null ? "" : raw.trim();
        try {
            URI uri = URI.create(value);
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            if (!"http".equals(scheme) && !"https".equals(scheme)) {
                throw new BusinessException("只支持 http/https 网页链接");
            }
            String host = uri.getHost();
            if (host == null || host.isBlank()) {
                throw new BusinessException("网页链接缺少域名");
            }
            if (blockPrivateNetwork) {
                assertPublicHost(host);
            }
            return uri.toString();
        } catch (IllegalArgumentException e) {
            throw new BusinessException("网页链接格式不正确");
        }
    }

    void assertConnectTarget(String url) {
        if (!blockPrivateNetwork) return;
        try {
            String host = URI.create(url).getHost();
            if (host == null || host.isBlank()) {
                throw new BusinessException("网页链接缺少域名");
            }
            assertPublicHost(host);
        } catch (IllegalArgumentException e) {
            throw new BusinessException("网页链接格式不正确");
        }
    }

    private void assertPublicHost(String host) {
        String lower = host.toLowerCase(Locale.ROOT);
        if ("localhost".equals(lower) || lower.endsWith(".localhost")) {
            throw new BusinessException("不允许抓取本机地址");
        }
        try {
            for (InetAddress address : InetAddress.getAllByName(host)) {
                if (isBlockedAddress(address)) {
                    throw new BusinessException("不允许抓取内网地址");
                }
            }
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            throw new BusinessException("无法解析网页域名");
        }
    }

    /**
     * 内网地址：IPv4 的私网/回环/链路本地/组播/CGNAT，IPv6 的回环/链路本地/ULA（fc00::/7），
     * 以及 IPv4-mapped IPv6（::ffff:10.0.0.1）。Java 的 isSiteLocalAddress 对 IPv6 只认已废弃的 fec0::/10，
     * ULA 不满足任何一条，所以单独判（第三百零一轮 G1）。
     */
    private boolean isBlockedAddress(InetAddress address) {
        if (address.isAnyLocalAddress()
                || address.isLoopbackAddress()
                || address.isLinkLocalAddress()
                || address.isSiteLocalAddress()
                || address.isMulticastAddress()
                || isCarrierNat(address)
                || isUniqueLocalIpv6(address)) {
            return true;
        }
        if (address instanceof Inet6Address) {
            byte[] bytes = address.getAddress();
            boolean firstTenZero = true;
            for (int i = 0; i < 10; i++) {
                if (bytes[i] != 0) { firstTenZero = false; break; }
            }
            // IPv4-mapped（::ffff:10.0.0.5）与 IPv4-compatible（::127.0.0.1，已废弃但 JDK 仍认）
            if (firstTenZero && (bytes[10] & 0xFF) == 0xFF && (bytes[11] & 0xFF) == 0xFF) {
                return isBlockedAddress(ipv4(bytes, 12));
            }
            if (firstTenZero && bytes[10] == 0 && bytes[11] == 0) {
                return isBlockedAddress(ipv4(bytes, 12));
            }
            // NAT64 64:ff9b::/96：最后 4 字节是 IPv4
            if ((bytes[0] & 0xFF) == 0x00 && (bytes[1] & 0xFF) == 0x64
                    && (bytes[2] & 0xFF) == 0xFF && (bytes[3] & 0xFF) == 0x9B) {
                return isBlockedAddress(ipv4(bytes, 12));
            }
            // 6to4 2002::/16：第 3–6 字节是 IPv4
            if ((bytes[0] & 0xFF) == 0x20 && (bytes[1] & 0xFF) == 0x02) {
                return isBlockedAddress(ipv4(bytes, 2));
            }
        }
        return false;
    }

    private InetAddress ipv4(byte[] bytes, int offset) {
        try {
            return InetAddress.getByAddress(new byte[]{bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]});
        } catch (UnknownHostException e) {
            throw new IllegalStateException(e);
        }
    }

    private boolean isUniqueLocalIpv6(InetAddress address) {
        byte[] bytes = address.getAddress();
        return bytes.length == 16 && (bytes[0] & 0xFE) == 0xFC;   // fc00::/7
    }

    private boolean isCarrierNat(InetAddress address) {
        byte[] bytes = address.getAddress();
        return bytes.length == 4
                && (bytes[0] & 0xFF) == 100
                && (bytes[1] & 0xC0) == 64;
    }

    private String clean(String value) {
        return value == null ? "" : value.replaceAll("\\s+", " ").trim();
    }

    private String limit(String value, int max) {
        return value.length() <= max ? value : value.substring(0, max) + "...";
    }

    private String safeMessage(Exception e) {
        String message = e.getMessage();
        return message == null || message.isBlank() ? e.getClass().getSimpleName() : limit(message, 180);
    }
}
