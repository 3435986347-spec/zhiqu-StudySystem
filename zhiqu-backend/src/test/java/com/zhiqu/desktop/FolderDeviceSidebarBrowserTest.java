package com.zhiqu.desktop;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.NodeRunner;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 第二百五十四轮：文件夹里的对话按设备隔离，只聊天照旧全设备同步。
 *
 * <p>这不是几何判据，是「用户看到的左侧到底画了什么」：把发布版 {@code assets/pages/ai-assistant.js}
 * 整份内联进一个页面，在真的 WKWebView（无窗口）里跑发布版的 {@code loadLocalChats}，只把外壳桥和账号数据换成桩，
 * 然后读回左侧文件夹栏的 DOM。node 行为判据（{@code folder-device-scope-check.js}）盯逻辑，这里盯真浏览器里真画出来的东西。
 */
class FolderDeviceSidebarBrowserTest {

    @TempDir
    Path tmp;

    @Test
    @DisplayName("真 WKWebView 里：这台设备的文件夹对话和只聊天在，另一台设备 / 另一台电脑的文件夹和对话都不在")
    void 左侧只画这台设备的文件夹对话() throws Exception {
        Assumptions.assumeTrue(System.getProperty("os.name", "").toLowerCase().contains("mac"), "WKWebView 只在 macOS 上");
        Assumptions.assumeFalse(Boolean.getBoolean("zhiqu.skipSwiftTests"), "按 -Dzhiqu.skipSwiftTests=true 跳过");
        assertTrue(Files.isExecutable(Path.of("/usr/bin/swiftc")), "缺少 swiftc；安装 Xcode 命令行工具，或显式 -Dzhiqu.skipSwiftTests=true");

        Path page = tmp.resolve("folder-device-sidebar.html");
        Assumptions.assumeTrue(NodeRunner.run(Path.of("src/test/resources/js/folder-device-sidebar-fixture.js"),
                Path.of("src/main/resources/static"), page.toString()), "按 -Dzhiqu.skipNodeTests=true 跳过");

        Path bin = tmp.resolve("folder-device-sidebar-check");
        DesktopPageViewTest.run(600, "/usr/bin/swiftc", "-O", "-o", bin.toString(),
                "src/test/resources/swift/folder-device-sidebar-check.swift");
        String text = DesktopPageViewTest.run(60, bin.toString(), page.toString());
        Map<?, ?> out = new ObjectMapper().readValue(text.trim(), Map.class);

        assertNull(out.get("error"), "页面在 WebKit 里报错了：" + out.get("error"));
        assertEquals("dev-mine-0001", out.get("deviceId"), "页面没拿到这台设备的设备号");
        // /proj/history 是外壳说「能读历史记录」的文件夹：应该在左侧出现（但还是要把加号点成重新授权）
        assertEquals(List.of("/proj/mine", "/proj/history"), out.get("folders"), "左侧文件夹不是这台电脑授权过 / 有历史记录的那些");
        List<String> rows = ((List<?>) out.get("rows")).stream().map(String::valueOf).sorted().toList();
        assertEquals(List.of("app-1|/proj/mine", "app-3|/proj/mine"), rows,
                "文件夹下面不是只有这台设备的对话（app-1 有设备号、app-3 是没有设备号的旧数据）");
        assertEquals(List.of("5"), out.get("chatOnly"), "只聊天没有照旧出现（它不该按设备分）");

        String visible = String.valueOf(out.get("text"));
        assertTrue(visible.contains("本机文件夹里的"), "这台设备自己的文件夹对话没画出来");
        assertTrue(visible.contains("旧数据本机文件"), "没有设备号、但属于这台电脑的旧文件夹对话没画出来");
        assertTrue(visible.contains("只聊天"), "只聊天那一行没画出来");
        assertFalse(visible.contains("另一台同路径的"), "另一台设备在同一个路径建的对话被画出来了");
        assertFalse(visible.contains("以前那台电脑的文件夹"), "另一台电脑的文件夹被画到了这台电脑的左侧");
        assertFalse(visible.contains("设备还是这台、文件夹已经不在列表里"),
                "文件夹已经不在本机列表里，文件夹对话还画出来（右侧加号会提示没授权）");
        assertFalse(visible.contains("gone-but-remembered"),
                "过期的最近项目还列在左侧（点开会提示「还没在本机授权过」）");

        Map<?, ?> pick = (Map<?, ?>) out.get("historyPick");
        assertNotNull(pick, "没有取到「历史文件夹点加号」的结果");
        assertEquals(1, ((Number) pick.get("pickCalls")).intValue(), "加号没有先弹系统的「选文件夹」框");
        assertTrue(String.valueOf(pick.get("toast")).contains("选一次"),
                "没有说清这个文件夹要先选一次：" + pick.get("toast"));
        assertEquals("/proj/history", pick.get("currentFolder"), "选回来之后没有接着在这个文件夹里新建");
    }
}
