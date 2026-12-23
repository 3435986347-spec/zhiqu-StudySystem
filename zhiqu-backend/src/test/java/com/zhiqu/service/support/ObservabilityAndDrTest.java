package com.zhiqu.service.support;

import com.zhiqu.rag.RagMetricsService;
import com.zhiqu.service.ai.ProviderCircuitBreaker;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.actuate.health.Health;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ObservabilityAndDrTest {

    @Test
    @DisplayName("Actuator HealthIndicator 与 Micrometer 指标正确反映 RAG 降级与模型熔断状态")
    void exportsHealthAndMetrics() {
        RagMetricsService rag = new RagMetricsService();
        rag.recordFallback("TIMEOUT");
        ProviderCircuitBreaker cb = new ProviderCircuitBreaker(1, 30_000L, Clock.systemUTC());
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        ObservabilityHealthAndMetrics obs = new ObservabilityHealthAndMetrics(rag, cb, registry);

        Health up = obs.health();
        assertEquals("UP", up.getStatus().getCode());
        assertEquals(1.0, registry.get("zhiqu.rag.fallbacks.total").gauge().value());

        cb.recordFailure("OPENAI_COMPATIBLE@api.example.com", true);
        Health degraded = obs.health();
        assertEquals("DEGRADED", degraded.getStatus().getCode());
        assertEquals(1.0, registry.get("zhiqu.provider.circuits.open").gauge().value());
    }

    @Test
    @DisplayName("backup-zhiqu.sh 实现主密钥分包、SHA256 校验与可选加密异地同步，且恢复演练脚本语法正确")
    void backupScriptSeparatesMasterKeyAndSupportsOffsiteEncryption() throws Exception {
        String backup = Files.readString(Path.of("..", "deploy", "ubuntu", "backup-zhiqu.sh"), StandardCharsets.UTF_8);
        assertTrue(backup.contains("data-$STAMP.tar.gz") && backup.contains("config-$STAMP.tar.gz"),
                "业务数据与含主密钥的 config 必须分包归档");
        assertTrue(backup.contains("SHA256SUMS-$STAMP.txt"), "应生成 SHA-256 校验清单");
        assertTrue(backup.contains("BACKUP_OFFSITE_TARGET") && backup.contains("BACKUP_KEY_OFFSITE_TARGET"),
                "应支持数据与主密钥分目标异地同步");
        assertTrue(backup.contains("openssl enc -aes-256-cbc -pbkdf2"), "异地同步前应支持强口令加密");
        assertFalse(backup.contains("tar -czf \"$DEST/.files-$STAMP.tmp\" \"${FILES[@]}\""),
                "旧的混合数据+主密钥归档应已替换为分包方式");

        Path drill = Path.of("..", "deploy", "ubuntu", "verify-backup-restore.sh");
        assertTrue(Files.isRegularFile(drill), "缺少灾备恢复演练脚本");
        Process p = new ProcessBuilder("bash", "-n", drill.toString()).redirectErrorStream(true).start();
        assertEquals(0, p.waitFor(), "verify-backup-restore.sh 语法错误");
    }
}
