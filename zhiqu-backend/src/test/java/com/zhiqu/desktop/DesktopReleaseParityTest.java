package com.zhiqu.desktop;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.service.desktop.DesktopDownloads;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 桌面双端发布一致性与签名流水线守卫：防止 macOS 与 Windows 默认版本号长期漂移，
 * 并确保双端签名参数、CI 自动化工作流与 CLI 许可证元数据保持有效。
 */
class DesktopReleaseParityTest {

    @Test
    @DisplayName("macOS 与 Windows 打包脚本默认版本号一致，且均支持正式代码签名参数")
    void dualPlatformScriptsAlignedAndSignable() throws Exception {
        String mac = Files.readString(Path.of("..", "deploy", "desktop", "package-macos-native.sh"), StandardCharsets.UTF_8);
        String win = Files.readString(Path.of("..", "deploy", "desktop", "package-windows-native.ps1"), StandardCharsets.UTF_8);

        Matcher mv = Pattern.compile("VERSION=\"\\$\\{1:-(\\d+\\.\\d+\\.\\d+)\\}\"").matcher(mac);
        Matcher wv = Pattern.compile("\\[string\\]\\$Version\\s*=\\s*\"(\\d+\\.\\d+\\.\\d+)\"").matcher(win);
        assertTrue(mv.find(), "macOS 打包脚本未声明默认版本号");
        assertTrue(wv.find(), "Windows 打包脚本未声明默认版本号");
        assertEquals(mv.group(1), wv.group(1), "macOS 与 Windows 打包脚本默认版本号不一致");

        assertTrue(mac.contains("MACOS_SIGN_IDENTITY") && mac.contains("notarytool"), "macOS 脚本缺少 Developer ID 签名与公证支持");
        assertTrue(win.contains("signtool.exe") && win.contains("WIN_SIGN_PFX"), "Windows 脚本缺少 Authenticode 签名支持");
    }

    @Test
    @DisplayName("双端桌面发布流水线同时构建 macOS 与 Windows 并校验版本号一致")
    void desktopReleaseWorkflowCoversBothPlatforms() throws Exception {
        Path wf = Path.of("..", ".github", "workflows", "desktop-release.yml");
        assertTrue(Files.isRegularFile(wf), "缺少 .github/workflows/desktop-release.yml");
        String yaml = Files.readString(wf, StandardCharsets.UTF_8);
        assertTrue(yaml.contains("package-macos-native.sh"), "缺少 macOS 打包任务");
        assertTrue(yaml.contains("package-windows-native.ps1"), "缺少 Windows 打包任务");
        assertTrue(yaml.contains("desktop-manifest.json"), "缺少双端 SHA-256 发布清单汇总");
        assertTrue(yaml.contains("mac['version'] == win['version']"), "缺少双端版本一致性强断言");
    }

    @Test
    @DisplayName("zhiqu-cli/package.json 去掉学习系统旧文案并附带正式 LICENSE")
    void cliPackageMetadataClean() throws Exception {
        Path pkgPath = Path.of("..", "zhiqu-cli", "package.json");
        JsonNode pkg = new ObjectMapper().readTree(Files.readString(pkgPath, StandardCharsets.UTF_8));
        assertFalse(pkg.path("description").asText().contains("学习数据"), "CLI 包描述仍残留「学习数据」");
        assertFalse("UNLICENSED".equalsIgnoreCase(pkg.path("license").asText()), "CLI license 不应再为 UNLICENSED");
        assertTrue(Files.isRegularFile(Path.of("..", "zhiqu-cli", "LICENSE")), "缺少 zhiqu-cli/LICENSE 文件");
    }

    @Test
    @DisplayName("DesktopDownloads.parityReport 准确识别双端版本一致与滞后")
    void parityReportDetectsDrift(@TempDir Path dir) throws Exception {
        DesktopDownloads dl = new DesktopDownloads(dir.toString());
        Files.writeString(dir.resolve("知趣象限-2.1.0.dmg"), "mac");
        Files.writeString(dir.resolve("知趣象限-1.7.1-win-x64.exe"), "win-old");
        Map<String, Object> drift = dl.parityReport();
        assertEquals(false, drift.get("aligned"));
        assertEquals("2.1.0", drift.get("macosVersion"));
        assertEquals("1.7.1", drift.get("windowsVersion"));

        Thread.sleep(20);
        Files.writeString(dir.resolve("知趣象限-2.1.0-win-x64.exe"), "win-new");
        Map<String, Object> ok = dl.parityReport();
        assertEquals(true, ok.get("aligned"));
        assertEquals("2.1.0", ok.get("windowsVersion"));
    }
}
