package com.zhiqu.controller;

import com.zhiqu.common.Result;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.share.ShareSnapshotService;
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
     * 服务端直出只读分享页（带 OpenGraph 卡片元标签与品牌落款，兼容微信/飞书/Slack 链接预览）。
     */
    @GetMapping(value = "/s/{token}", produces = MediaType.TEXT_HTML_VALUE)
    public ResponseEntity<String> viewPublicHtml(@PathVariable String token,
                                                 @RequestParam(required = false) String passcode) {
        Map<String, Object> view = shareService.viewPublic(token, passcode);
        String title = HtmlUtils.htmlEscape(String.valueOf(view.getOrDefault("title", "知趣分享")));
        boolean locked = Boolean.TRUE.equals(view.get("passcodeRequired"));
        String bodyHtml = locked
                ? "<form method=\"get\"><label>该内容受口令保护：</label><input name=\"passcode\" type=\"password\" required><button type=\"submit\">查看</button></form>"
                : "<pre>" + HtmlUtils.htmlEscape(String.valueOf(view.getOrDefault("contentMarkdown", ""))) + "</pre>";
        String html = "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"UTF-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<title>" + title + " · 知趣·象限</title>"
                + "<meta property=\"og:title\" content=\"" + title + "\">"
                + "<meta property=\"og:description\" content=\"来自知趣·象限 AI 办公助手的只读内容快照\">"
                + "</head><body><main><header><h1>" + title + "</h1></header>"
                + bodyHtml
                + "<footer><a href=\"/\">由 知趣·象限 AI 办公助手 生成</a></footer></main></body></html>";
        return ResponseEntity.ok().contentType(MediaType.TEXT_HTML).body(html);
    }
}
