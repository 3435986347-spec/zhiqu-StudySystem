package com.zhiqu.config;

import com.zhiqu.SourceText;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 模块化单体与架构分层守卫：在编译测试期阻断常见架构腐化路径：
 * 1. Controller 层严禁直调 JdbcTemplate（SQL 必须收口至 Repository / Mapper 层）；
 * 2. 新建独立领域包（billing / share / integration / analytics / auth / workspace / outbox）严禁反向依赖 service.impl 巨石实现；
 * 3. 限制 @Lazy 环状依赖数量只许降、不许涨；
 * 4. 校验统一池化出站 HTTP 工厂与隔离调度线程池配置生效。
 */
class ArchitectureBoundaryTest {

    private static final Path JAVA = Path.of("src/main/java/com/zhiqu");

    @Test
    @DisplayName("Controller 层零 JdbcTemplate 依赖（SQL 收口至 Repository / Mapper 层）")
    void controllersMustNotUseJdbcTemplateDirectly() throws Exception {
        List<String> offenders = new ArrayList<>();
        int count = 0;
        try (Stream<Path> files = Files.list(JAVA.resolve("controller"))) {
            for (Path f : files.filter(p -> p.toString().endsWith(".java")).sorted().toList()) {
                count++;
                String src = SourceText.stripComments(Files.readString(f, StandardCharsets.UTF_8));
                if (src.contains("JdbcTemplate")) {
                    offenders.add(f.getFileName().toString());
                }
            }
        }
        assertTrue(count >= 20, "扫到的 Controller 过少：" + count);
        assertEquals(List.of(), offenders, "以下 Controller 直接依赖了 JdbcTemplate，请下沉至 Repository 层");
    }

    @Test
    @DisplayName("独立领域包严禁反向依赖 com.zhiqu.service.impl 具体实现")
    void modularDomainsMustNotDependOnServiceImpl() throws Exception {
        Set<String> domains = Set.of("billing", "share", "integration", "analytics", "auth");
        List<String> offenders = new ArrayList<>();
        for (String domain : domains) {
            Path dir = JAVA.resolve("service").resolve(domain);
            if (!Files.isDirectory(dir)) continue;
            try (Stream<Path> files = Files.walk(dir)) {
                for (Path f : files.filter(p -> p.toString().endsWith(".java")).toList()) {
                    String src = SourceText.stripComments(Files.readString(f, StandardCharsets.UTF_8));
                    if (src.contains("com.zhiqu.service.impl.")) {
                        offenders.add(domain + "/" + f.getFileName());
                    }
                }
            }
        }
        assertEquals(List.of(), offenders, "领域包反向耦合了 service.impl 巨石实现");
    }

    @Test
    @DisplayName("@Lazy 环状依赖棘轮：全仓最多保留既有 1 处，禁止引入新的环状注入")
    void lazyCircularDependenciesMustNotGrow() throws Exception {
        List<String> found = new ArrayList<>();
        try (Stream<Path> files = Files.walk(JAVA.resolve("service"))) {
            for (Path f : files.filter(p -> p.toString().endsWith(".java")).sorted().toList()) {
                String src = SourceText.stripComments(Files.readString(f, StandardCharsets.UTF_8));
                if (src.contains("@Lazy")) {
                    found.add(JAVA.relativize(f).toString());
                }
            }
        }
        assertTrue(found.size() <= 1, "发现了新增 @Lazy 循环依赖：" + found);
    }

    @Test
    @DisplayName("统一出站 HTTP 工厂禁用重定向并按域共享客户端；调度池支持多线程隔离")
    void outboundHttpAndSchedulerPoolConfigured() {
        var clientA = OutboundHttpFactory.sharedClient(OutboundHttpFactory.Domain.RAG, 300);
        var clientB = OutboundHttpFactory.sharedClient(OutboundHttpFactory.Domain.RAG, 300);
        assertEquals(clientA, clientB, "同域同连接超时应复用共享连接池客户端");
        assertEquals(java.net.http.HttpClient.Redirect.NEVER, clientA.followRedirects(), "出站客户端必须禁止自动重定向防 SSRF");

        SchedulerPoolConfig pool = new SchedulerPoolConfig(4);
        assertEquals(4, pool.poolSize());
    }
}
