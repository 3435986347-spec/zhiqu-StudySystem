package com.zhiqu.service.privacy;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EnvelopeAndBlindIndexTest {

    private static final String KEY_V1 = "zhiqu-master-key-v1-for-unit-tests-2026";
    private static final String KEY_V2 = "zhiqu-rotated-master-key-v2-unit-tests-2026";

    @Test
    @DisplayName("信封加密支持独立 DEK 加密、零重写主密文的 KEK 版本轮换以及旧密文兼容解密")
    void envelopeEncryptRewrapAndLegacyCompat() {
        SensitiveCryptoService legacy = new SensitiveCryptoService(KEY_V1);
        EnvelopeCryptoService envelope = new EnvelopeCryptoService(KEY_V1, legacy);
        envelope.registerKek(2, KEY_V2);

        String plain = "机密项目方案：2026 Q4 预算与客户清单";
        String envV1 = envelope.encryptEnvelope(plain, 1);
        assertTrue(EnvelopeCryptoService.isEnvelope(envV1));
        assertEquals(plain, envelope.decrypt(envV1));

        // 轮换到 KEK v2：主密文段保持原字节，仅重包 32B DEK
        String envV2 = envelope.rewrapEnvelope(envV1, 2);
        assertTrue(envV2.startsWith("env:v1:2:"));
        assertEquals(envV1.split(":", 5)[4], envV2.split(":", 5)[4], "轮换 KEK 不应重写主密文载荷");
        assertNotEquals(envV1.split(":", 5)[3], envV2.split(":", 5)[3], "wrapped DEK 应当更新");
        assertEquals(plain, envelope.decrypt(envV2));

        // 向下兼容既有 AesGcmCipher 密文
        String legacyCipher = legacy.encrypt("老版本密文");
        assertEquals("老版本密文", envelope.decrypt(legacyCipher));
    }

    @Test
    @DisplayName("HMAC 盲索引支持中英文子串精确匹配且零明文泄露")
    void blindIndexMatchesCjkAndAsciiWithoutLeakingPlaintext() {
        BlindIndexService index = new BlindIndexService(KEY_V1);
        Set<String> tokens = index.indexTokens("task.title", "季度汇报 Quarter Review 2026");
        assertFalse(tokens.isEmpty());
        for (String t : tokens) {
            assertEquals(16, t.length());
            assertFalse(t.contains("季度") || t.contains("quarter"));
        }
        assertTrue(index.matchesAllQueryTokens(tokens, "task.title", "季度汇报"));
        assertTrue(index.matchesAllQueryTokens(tokens, "task.title", "quarter 2026"));
        assertFalse(index.matchesAllQueryTokens(tokens, "task.title", "财务审计"));
    }
}
