package com.zhiqu.controller;

import com.zhiqu.common.BusinessException;
import com.zhiqu.common.Result;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.share.ShareSnapshotService;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.util.HtmlUtils;

import java.util.List;
import java.util.Map;

@RestController
public class ShareController {

    private final ShareSnapshotService shareService;

    public ShareController(ShareSnapshotService shareService) {
        this.shareService = shareService;
    }

    @PostMapping("/api/shares")
    public Result<Map<String, Object>> create(@RequestBody Map<String, Object> body) {
        String type = body.get("resourceType") == null ? "WIKI_PAGE" : String.valueOf(body.get("resourceType"));
        Long resourceId = body.get("resourceId") instanceof Number n ? n.longValue() : null;
        String title = body.get("title") == null ? "" : String.valueOf(body.get("title"));
        String content = body.get("contentMarkdown") == null ? "" : String.valueOf(body.get("contentMarkdown"));
        String passcode = body.get("passcode") == null ? null : String.valueOf(body.get("passcode"));
        Integer expires = body.get("expiresInDays") instanceof Number n ? n.intValue() : null;
        return Result.success(shareService.create(
                SecurityUtils.getCurrentUserId(), type, resourceId, title, content, passcode, expires));
    }

    @GetMapping("/api/shares")
    public Result<List<Map<String, Object>>> listMine() {
        return Result.success(shareService.listMine(SecurityUtils.getCurrentUserId()));
    }

    @DeleteMapping("/api/shares/{token}")
    public Result<Map<String, Object>> revoke(@PathVariable String token) {
        return Result.success(shareService.revoke(SecurityUtils.getCurrentUserId(), token));
    }

    @GetMapping("/api/public/shares/{token}")
    public Result<Map<String, Object>> viewPublicJson(
            @PathVariable String token,
            @RequestParam(required = false) String passcode,
            @RequestHeader(value = "X-Share-Passcode", required = false) String headerPasscode) {
        String code = (passcode != null && !passcode.isBlank()) ? passcode : headerPasscode;
        return Result.success(shareService.viewPublic(token, code));
    }

    /**
     * 服务端直出只读分享页（带 OpenGraph 卡片元标签、排版样式与安全 Markdown 渲染，口令表单走 POST 防止口令落入 URL 与访问日志）。
     */
    @GetMapping(value = "/s/{token}", produces = MediaType.TEXT_HTML_VALUE)
    public ResponseEntity<String> viewPublicHtml(@PathVariable String token,
                                                 @RequestParam(required = false) String passcode) {
        return renderPublicShareHtml(token, passcode);
    }

    @PostMapping(value = "/s/{token}", consumes = MediaType.APPLICATION_FORM_URLENCODED_VALUE, produces = MediaType.TEXT_HTML_VALUE)
    public ResponseEntity<String> unlockPublicHtml(@PathVariable String token,
                                                   @RequestParam(required = false) String passcode) {
        return renderPublicShareHtml(token, passcode);
    }

    private ResponseEntity<String> renderPublicShareHtml(String token, String passcode) {
        Map<String, Object> view;
        String errorNotice = null;
        HttpStatus status = HttpStatus.OK;
        try {
            view = shareService.viewPublic(token, passcode);
        } catch (BusinessException ex) {
            if (passcode != null && ex.getMessage() != null && ex.getMessage().contains("口令")) {
                view = shareService.viewPublic(token, null);
                errorNotice = ex.getMessage();
                status = HttpStatus.FORBIDDEN;
            } else {
                throw ex;
            }
        }
        String title = HtmlUtils.htmlEscape(String.valueOf(view.getOrDefault("title", "知趣分享")));
        boolean locked = Boolean.TRUE.equals(view.get("passcodeRequired"));
        String errHtml = errorNotice == null ? ""
                : "<p class=\"zq-share-err\" role=\"alert\">" + HtmlUtils.htmlEscape(errorNotice) + "</p>";
        String bodyHtml = locked
                ? "<form method=\"post\" class=\"zq-share-gate\"><label for=\"zq-sh-code\">该内容受口令保护，请输入访问口令：</label>"
                + errHtml
                + "<div class=\"zq-share-gate-row\"><input id=\"zq-sh-code\" name=\"passcode\" type=\"password\" class=\"zq-input\" required autofocus>"
                + "<button type=\"submit\" class=\"zq-btn\">解锁查看</button></div></form>"
                : "<article class=\"zq-md\">" + renderSafeMarkdown(String.valueOf(view.getOrDefault("contentMarkdown", ""))) + "</article>";
        String html = "<!DOCTYPE html><html lang=\"zh-CN\" data-zq-mode=\"light\" data-zq-accent=\"mono\"><head><meta charset=\"UTF-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<title>" + title + " · 知趣·象限</title>"
                + "<meta property=\"og:title\" content=\"" + title + "\">"
                + "<meta property=\"og:description\" content=\"来自知趣·象限 AI 办公助手的只读内容快照\">"
                + "<link rel=\"stylesheet\" href=\"/assets/zhiqu-ui.css\">"
                + "<style>.zq-pub-shell{max-width:780px;margin:0 auto;padding:40px 20px 64px;}"
                + ".zq-pub-card{background:var(--zq-card);border:1px solid var(--zq-border);border-radius:var(--zq-rl);padding:32px;box-shadow:var(--zq-sh1);}"
                + ".zq-pub-head{padding-bottom:18px;margin-bottom:22px;border-bottom:1px solid var(--zq-border-soft);}"
                + ".zq-pub-head h1{margin:0 0 6px;font-size:var(--zq-fs-2xl);font-weight:var(--zq-fw-medium);}"
                + ".zq-pub-meta{color:var(--zq-text3);font-size:var(--zq-fs-xs);}"
                + ".zq-share-gate{display:flex;flex-direction:column;gap:12px;}"
                + ".zq-share-gate-row{display:flex;gap:10px;max-width:380px;}"
                + ".zq-share-err{margin:0;color:var(--zq-danger);font-size:var(--zq-fs-sm);}"
                + ".zq-pub-foot{margin-top:24px;text-align:center;color:var(--zq-text3);font-size:var(--zq-fs-xs);}"
                + ".zq-pub-foot a{color:var(--zq-text2);text-decoration:none;}</style>"
                + "</head><body><main class=\"zq-pub-shell\"><section class=\"zq-pub-card\">"
                + "<header class=\"zq-pub-head\"><h1>" + title + "</h1><div class=\"zq-pub-meta\">只读内容快照 · 知趣·象限 AI 办公助手</div></header>"
                + bodyHtml
                + "</section><footer class=\"zq-pub-foot\"><a href=\"/\">由 知趣·象限 AI 办公助手 生成 · 免费开始使用</a></footer></main></body></html>";
        return ResponseEntity.status(status).contentType(MediaType.TEXT_HTML).body(html);
    }

    private static String renderSafeMarkdown(String md) {
        StringBuilder out = new StringBuilder();
        boolean inList = false;
        boolean inCode = false;
        for (String rawLine : md.replace("\r\n", "\n").split("\n", -1)) {
            if (rawLine.startsWith("```")) {
                if (inList) { out.append("</ul>"); inList = false; }
                out.append(inCode ? "</code></pre>" : "<pre><code>");
                inCode = !inCode;
                continue;
            }
            if (inCode) {
                out.append(HtmlUtils.htmlEscape(rawLine)).append("\n");
                continue;
            }
            String line = rawLine.trim();
            if (line.isEmpty()) {
                if (inList) { out.append("</ul>"); inList = false; }
                continue;
            }
            if (line.startsWith("### ")) {
                if (inList) { out.append("</ul>"); inList = false; }
                out.append("<h3>").append(inlineMd(line.substring(4))).append("</h3>");
            } else if (line.startsWith("## ")) {
                if (inList) { out.append("</ul>"); inList = false; }
                out.append("<h2>").append(inlineMd(line.substring(3))).append("</h2>");
            } else if (line.startsWith("# ")) {
                if (inList) { out.append("</ul>"); inList = false; }
                out.append("<h1>").append(inlineMd(line.substring(2))).append("</h1>");
            } else if (line.startsWith("- ") || line.startsWith("* ")) {
                if (!inList) { out.append("<ul>"); inList = true; }
                out.append("<li>").append(inlineMd(line.substring(2))).append("</li>");
            } else {
                if (inList) { out.append("</ul>"); inList = false; }
                out.append("<p>").append(inlineMd(line)).append("</p>");
            }
        }
        if (inList) out.append("</ul>");
        if (inCode) out.append("</code></pre>");
        return out.toString();
    }

    private static String inlineMd(String raw) {
        String escaped = HtmlUtils.htmlEscape(raw);
        escaped = escaped.replaceAll("\\*\\*([^*]+)\\*\\*", "<strong>$1</strong>");
        escaped = escaped.replaceAll("`([^`]+)`", "<code>$1</code>");
        return escaped;
    }
}
