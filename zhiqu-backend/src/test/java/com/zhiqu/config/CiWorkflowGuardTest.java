package com.zhiqu.config;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * CI 门禁与基准评测流水线防退化守卫：确保 Docker 集成测试不会在 CI 中被静默跳过，
 * 且后端、CLI、RAG 旁路与部署脚本全部纳入自动检查。
 */
class CiWorkflowGuardTest {

    private static final Path WORKFLOWS = Path.of("..", ".github", "workflows");

    @Test
    @DisplayName("CI 流水线覆盖后端全量 Testcontainers、zhiqu-cli、RAG 旁路与部署脚本")
    void ciWorkflowCoversAllSubsystems() throws Exception {
        Path ci = WORKFLOWS.resolve("ci.yml");
        assertTrue(Files.isRegularFile(ci), "缺少 .github/workflows/ci.yml");
        String yaml = Files.readString(ci, StandardCharsets.UTF_8);

        assertTrue(yaml.contains("mvn -B clean test"), "CI 后端任务应运行完整 clean test（包含 Testcontainers）");
        assertFalse(yaml.contains("-Dzhiqu.skipDockerTests=true"), "CI 中不得跳过 Docker 集成测试");
        assertTrue(yaml.contains("docker info"), "CI 应校验 Docker 守护进程可用");
        assertTrue(yaml.contains("working-directory: zhiqu-cli") && yaml.contains("npm test"),
                "CI 应运行 zhiqu-cli 测试");
        assertTrue(yaml.contains("working-directory: rag-service") && yaml.contains("pytest"),
                "CI 应运行 rag-service 契约测试");
        assertTrue(yaml.contains("bash -n") && yaml.contains("deploy/ubuntu/pinglet"),
                "CI 应校验 Ubuntu 部署脚本和 Pinglet 适配层测试");
    }

    @Test
    @DisplayName("评测流水线存在且默认不花钱，只在显式触发时执行付费烟测")
    void evalWorkflowGuardsSpend() throws Exception {
        Path eval = WORKFLOWS.resolve("eval-benchmark.yml");
        assertTrue(Files.isRegularFile(eval), "缺少 .github/workflows/eval-benchmark.yml");
        String yaml = Files.readString(eval, StandardCharsets.UTF_8);

        assertTrue(yaml.contains("agent-worker.test.mjs"), "评测流水线应验证 worker 单测");
        assertTrue(yaml.contains("score_humaneval_test.py"), "评测流水线应验证评分器自测");
        assertTrue(yaml.contains("ruler.mjs --list"), "评测流水线应校验 ruler 题库清单");
        assertTrue(yaml.contains("inputs.suite == 'ruler-smoke'"), "付费烟测必须显式手动选择");
    }
}
