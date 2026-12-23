package com.zhiqu.service.privacy;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 加密字段可搜索盲索引（Blind Index）：用带作用域的 HMAC-SHA256 对英文词元与中文双字切分生成定长哈希令牌，
 * 避免对加密任务/Wiki 标题检索时将数千条密文全量拉入 JVM 内存逐条解密。
 */
@Service
public class BlindIndexService {

    private static final Pattern ASCII_WORDS = Pattern.compile("[a-z0-9]{2,32}");
    private final byte[] indexKey;

    public BlindIndexService(@Value("${app.crypto.master-key}") String masterKey) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            md.update("zhiqu-blind-index-v1:".getBytes(StandardCharsets.UTF_8));
            this.indexKey = md.digest(masterKey.getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** 为一段明文（如任务标题）提取定长盲索引令牌集合（不含任何明文）。 */
    public Set<String> indexTokens(String scope, String plaintext) {
        Set<String> tokens = new LinkedHashSet<>();
        if (plaintext == null || plaintext.isBlank()) {
            return tokens;
        }
        String lower = plaintext.toLowerCase(Locale.ROOT).trim();
        Matcher ascii = ASCII_WORDS.matcher(lower);
        while (ascii.find() && tokens.size() < 64) {
            tokens.add(hashToken(scope, ascii.group()));
        }
        StringBuilder cjkRun = new StringBuilder();
        for (int i = 0; i < lower.length() && tokens.size() < 64; i++) {
            char ch = lower.charAt(i);
            if (isCjk(ch)) {
                cjkRun.append(ch);
            } else {
                emitBigrams(scope, cjkRun, tokens);
            }
        }
        emitBigrams(scope, cjkRun, tokens);
        return tokens;
    }

    public boolean matchesAllQueryTokens(Set<String> documentTokens, String scope, String query) {
        Set<String> queryTokens = indexTokens(scope, query);
        return !queryTokens.isEmpty() && documentTokens.containsAll(queryTokens);
    }

    private void emitBigrams(String scope, StringBuilder run, Set<String> out) {
        if (run.length() == 1 && out.size() < 64) {
            out.add(hashToken(scope, run.toString()));
        } else {
            for (int i = 0; i + 1 < run.length() && out.size() < 64; i++) {
                out.add(hashToken(scope, run.substring(i, i + 2)));
            }
        }
        run.setLength(0);
    }

    private String hashToken(String scope, String token) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(indexKey, "HmacSHA256"));
            byte[] raw = mac.doFinal((scope + ":" + token).getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(raw, 0, 8);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static boolean isCjk(char c) {
        Character.UnicodeBlock block = Character.UnicodeBlock.of(c);
        return block == Character.UnicodeBlock.CJK_UNIFIED_IDEOGRAPHS
                || block == Character.UnicodeBlock.CJK_UNIFIED_IDEOGRAPHS_EXTENSION_A
                || block == Character.UnicodeBlock.CJK_COMPATIBILITY_IDEOGRAPHS;
    }
}
