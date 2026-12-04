package com.zhiqu.desktop;

import com.zhiqu.NodeRunner;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Real page + renderChatSidebar + UI.js/CSS, in windowless WKWebView; geometry, not animation timing. */
class ChatSidebarLayoutTest {
    @TempDir Path tmp;

    @Test
    @DisplayName("只聊天加号滚到sticky收起键旁仍可点击，展开文件夹不挤动正文，收起竖条保持可用")
    void headerDoesNotOverlapStickyCollapse() throws Exception {
        Assumptions.assumeTrue(System.getProperty("os.name", "").toLowerCase().contains("mac"), "WKWebView 只在 macOS 上");
        Assumptions.assumeFalse(Boolean.getBoolean("zhiqu.skipSwiftTests"), "按 -Dzhiqu.skipSwiftTests=true 跳过");
        assertTrue(Files.isExecutable(Path.of("/usr/bin/swiftc")), "缺少 swiftc；安装 Xcode 命令行工具，或显式 -Dzhiqu.skipSwiftTests=true");
        Path assets = Path.of("src/main/resources/static"), page = Files.createDirectories(tmp.resolve("page"));
        Files.copy(assets.resolve("assets/zhiqu-ui.css"), page.resolve("zhiqu-ui.css"));
        Files.copy(assets.resolve("assets/zhiqu-ui.js"), page.resolve("zhiqu-ui.js"));
        Assumptions.assumeTrue(NodeRunner.run(Path.of("src/test/resources/js/chat-sidebar-markup.js"), assets, page.resolve("sidebar.html").toString()), "按 -Dzhiqu.skipNodeTests=true 跳过");
        Path bin = tmp.resolve("sidebar-check");
        DesktopPageViewTest.run(600, "/usr/bin/swiftc", "-O", "-o", bin.toString(), "src/test/resources/swift/chat-sidebar-layout-check.swift");
        for (int width : new int[]{1500, 960, 780, 390, 320}) {
            String text = DesktopPageViewTest.run(30, bin.toString(), page.toString(), String.valueOf(width));
            Map<String, String> out = new HashMap<>();
            for (String line : text.split("\n")) {
                int eq = line.indexOf('=');
                if (eq > 0) out.put(line.substring(0, eq), line.substring(eq + 1));
            }
            String context = width + "px: " + text;
            assertEquals("true", out.get("done"), context);
            assertEquals("65", out.get("rows"), context);
            assertEquals("1", out.get("scrolling"), context);
            assertEquals("scroll", out.get("overflow"), context);
            assertEquals("stable", out.get("gutter"), context);
            for (String key : new String[]{"clientDelta", "buttonDelta", "bodyDelta", "maxOverlap", "misses"})
                assertEquals(0, Double.parseDouble(out.get(key)), 0.01, key + ": " + context);
            assertTrue(Double.parseDouble(out.get("alignmentGap")) <= 1, context);
            assertEquals("1", out.get("alignedHit"), context);
            assertTrue(Integer.parseInt(out.get("visibleSamples")) >= 50, context);
            assertEquals("hidden", out.get("collapsedOverflow"), context);
            assertEquals("1", out.get("railInside"), context);
            assertEquals(14, Double.parseDouble(out.get("railIconWidth")), 0.01, context);
            String size = width >= 780 ? "collapsedWidth" : "collapsedHeight";
            assertEquals(width >= 780 ? 44 : 36, Double.parseDouble(out.get(size)), 0.01, context);
        }
    }
}
