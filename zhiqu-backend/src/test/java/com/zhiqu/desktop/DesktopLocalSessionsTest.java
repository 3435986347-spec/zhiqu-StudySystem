package com.zhiqu.desktop;

import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.fail;

/**
 * 第二百三十九轮：macOS 外壳读文件夹里的长记录。原来超过 2MB 整个读成空、超过 120 条只留开头，
 * 用户：「这台电脑上的文件夹聊天记录又没有读全」。现在从尾部读、留最新的 400 条、说前面还有。
 * 后端 {@code LocalSessionIndexTest}、Windows 外壳 {@code LocalSessions.cs} 是同一条界。
 */
class DesktopLocalSessionsTest {
    private static final Path SHELL = Path.of("../deploy/desktop/macos-shell");

    @TempDir
    Path tmp;

    @Test
    @DisplayName("长记录读到最后一句：2.7MB、600 条，留第 201 到 600 句并说前面还有")
    void 长记录() throws Exception {
        Assumptions.assumeTrue(System.getProperty("os.name", "").toLowerCase().contains("mac"), "外壳只在 macOS 上编译");
        Assumptions.assumeFalse(Boolean.getBoolean("zhiqu.skipSwiftTests"), "按 -Dzhiqu.skipSwiftTests=true 跳过");
        if (!new File("/usr/bin/swiftc").canExecute()) {
            fail("这台 Mac 上没有 swiftc（xcode-select --install）；确实要跳过就加 -Dzhiqu.skipSwiftTests=true");
        }
        Path src = Files.createDirectories(tmp.resolve("src"));
        Files.copy(Path.of("src/test/resources/swift/local-sessions-check.swift"), src.resolve("main.swift"));
        for (String f : new String[]{"LocalAgent.swift", "PageView.swift", "Server.swift", "MiniPanel.swift"}) {
            Files.copy(SHELL.resolve(f), src.resolve(f));
        }
        Path bin = tmp.resolve("check");
        DesktopPageViewTest.run(600, "/usr/bin/swiftc", "-O", "-framework", "AppKit", "-framework", "WebKit", "-framework", "UserNotifications",
                "-o", bin.toString(), src.resolve("main.swift").toString(), src.resolve("LocalAgent.swift").toString(),
                src.resolve("PageView.swift").toString(), src.resolve("Server.swift").toString(), src.resolve("MiniPanel.swift").toString());
        Path work = Files.createDirectories(tmp.resolve("work"));
        String text = DesktopPageViewTest.run(60, bin.toString(), work.toString());
        Map<String, String> r = new HashMap<>();
        for (String line : text.split("\n")) {
            int eq = line.indexOf('=');
            if (eq > 0) r.put(line.substring(0, eq), line.substring(eq + 1));
        }
        assertEquals("true", r.get("done"), "检查程序没有走完：\n" + text);
        assertEquals("400", r.get("long.count"), "长记录没读出最新的 400 条（原来超过 2MB 是 0 条）");
        assertEquals("第600句", r.get("long.last").trim(), "最后一句没读到");
        assertEquals("第201句", r.get("long.first").trim(), "留的不是最新的那一段");
        assertEquals("true", r.get("long.earlier"), "前面还有更早的，没说出来");
        assertEquals("1", r.get("short.count"));
        assertEquals("false", r.get("short.earlier"), "短的记录不该说前面还有");
        assertEquals("4", r.get("trace.count"), "工具调用的空正文assistant被丢了，或工具输出成了单独消息");
        assertEquals("先检查已有测试", r.get("trace.reasoning"));
        assertEquals("1", r.get("trace.calls"));
        assertEquals("shell", r.get("trace.tool"));
        assertEquals("1", r.get("trace.results"), "工具结果没有按调用编号匹配，或串到了下一轮");
        assertEquals("真实测试输出", r.get("trace.output"));
        assertEquals("saved-1", r.get("trace.saved"), "已有steps没有保留");
        assertEquals("2", r.get("boundary.count"), "无文字user不应被硬塞进显示消息列表");
        assertEquals("0", r.get("boundary.oldResults"), "工具结果越过纯图片用户消息串到了上一轮");
        assertEquals("本轮结果", r.get("boundary.newResult"));
    }

    @Test
    @DisplayName("Windows 外壳同一条界（这台 Mac 上编不了 C#，只看源码；真编译在 Windows 机器上）；页面说前面还有")
    void windows和页面() throws Exception {
        String cs = Files.readString(Path.of("../deploy/desktop/windows-shell/LocalSessions.cs"));
        org.junit.jupiter.api.Assertions.assertTrue(cs.contains("TailMessages = 400") && cs.contains("TailBytes = 32L * 1024 * 1024"),
                "Windows 外壳读记录还不是从尾部读 400 条");
        org.junit.jupiter.api.Assertions.assertFalse(cs.contains("MaxMessages"), "Windows 外壳还留着 120 条的上限");
        org.junit.jupiter.api.Assertions.assertTrue(cs.contains("{ \"earlier\", earlier }"), "Windows 外壳没说前面还有");
        String js = Files.readString(Path.of("src/main/resources/static/assets/pages/ai-assistant.js"));
        org.junit.jupiter.api.Assertions.assertTrue(js.contains("state.transcriptEarlier = !!(data && data.earlier)"), "页面不认 earlier");
        org.junit.jupiter.api.Assertions.assertTrue(js.contains("更早的消息没有显示"), "页面没说前面还有");
    }
}
