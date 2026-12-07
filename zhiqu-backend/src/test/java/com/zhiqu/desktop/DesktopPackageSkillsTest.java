package com.zhiqu.desktop;

import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 交付的 macOS 包里有没有那 8 个内置 skill（第二百七十一轮加进打包脚本的，桌面本机一轮靠
 * {@code code-host.js} 的 {@code hostSkills} 读包根下的 {@code skills/}）。
 *
 * <p>第二百七十一轮只验了「打包脚本里有一行 cp」，没在 Mac 上重打包 —— 结果线上 macOS 1.9.17
 * 的包里根本没有 {@code skills/}：桌面上一个内置 skill 都没有，模型也不知道自己有这些本事
 * （{@code scan()} 对不存在的目录直接返回空，不报错，坏得没有声音）。
 *
 * <p>这里对着**产物**量，不看脚本：
 * <ul>
 *   <li>包里 skill 的名单要和仓库一致（多一个少一个都红）；</li>
 *   <li>用**包里的 node** 跑**包里的** {@code src/skills.js}，真认得那 8 个（这是宿主那条路）；</li>
 *   <li>包里的 {@code src} 与仓库逐文件 sha256 相同 —— 防「拿旧包上传」。</li>
 * </ul>
 *
 * <p>没打过包时跳过（说清楚为什么跳过），不假装绿。
 */
class DesktopPackageSkillsTest {

    private static final Path ROOT = Path.of("..").toAbsolutePath().normalize();
    private static final Path APP = ROOT.resolve("build").resolve("desktop-native").resolve("知趣象限.app");
    private static final Path REPO_SKILLS = ROOT.resolve("zhiqu-cli").resolve("skills");
    private static final Path PACKED_CLI = APP.resolve("Contents").resolve("Resources").resolve("zhiqu-cli");

    @Test
    @DisplayName("交付的 macOS 包里内置 skill 齐不齐、包里的宿主认不认得、包里的 src 是不是最新的")
    void 包里的内置skill() throws Exception {
        Assumptions.assumeTrue(System.getProperty("os.name", "").toLowerCase().contains("mac"),
                "交付包检查只在 macOS 上有意义");
        Assumptions.assumeTrue(Files.isDirectory(APP),
                "还没有打过包：先跑 bash deploy/desktop/package-macos-native.sh <版本>");
        Assumptions.assumeTrue(Files.isDirectory(REPO_SKILLS), "仓库里找不到 zhiqu-cli/skills");

        Set<String> repo = skillDirs(REPO_SKILLS);
        assertTrue(repo.size() >= 8, "仓库里的内置 skill 名单不对：" + repo);

        // 1) 包里的名单要和仓库一致
        Path packedSkills = PACKED_CLI.resolve("skills");
        assertTrue(Files.isDirectory(packedSkills),
                "包里没有内置 skill（" + PACKED_CLI + "/skills 不在）—— 桌面本机一轮读不到，"
                        + "模型不会知道自己有这些本事；重打 macOS 包（deploy/desktop/package-macos-native.sh）");
        Set<String> packed = skillDirs(packedSkills);
        assertEquals(repo, packed, "包里的内置 skill 和仓库不一致（少的那个桌面上就用不了）：");
        for (String name : packed) {
            assertTrue(Files.isRegularFile(packedSkills.resolve(name).resolve("SKILL.md")),
                    "包里的 skill 少了正文：" + name + "/SKILL.md");
        }

        // 2) 包里的宿主真认得它们：用包里的 node 跑包里的 skills.js
        Path node = APP.resolve("Contents").resolve("Resources").resolve("node").resolve("bin").resolve("node");
        assertTrue(Files.isExecutable(node), "包里没有 node：" + node);
        Path script = Files.createTempFile("zq-packed-skills", ".mjs");
        Files.writeString(script, """
                import { hostSkills } from '%s';
                import { skillsBlock } from '%s';
                // 桌面本机那条路：hostSkills 读的是**包根下的** skills/，再由 skillsBlock 写进系统提示
                const skills = hostSkills({ root: process.argv[2], artifact: false },
                                        { desktop: true, userHome: process.argv[2] });
                const builtin = skills.filter((s) => s.source === 'builtin');
                process.stdout.write('NAMES\\n' + builtin.map((s) => s.name).join('\\n') + '\\nBLOCK\\n' + skillsBlock(builtin));
                """.formatted(PACKED_CLI.resolve("src").resolve("host").resolve("code-host.js").toUri().toASCIIString(),
                        PACKED_CLI.resolve("src").resolve("skills.js").toUri().toASCIIString()),
                StandardCharsets.UTF_8);
        ProcessBuilder pb = new ProcessBuilder(node.toString(), script.toString(), ROOT.toString());
        pb.redirectErrorStream(true);
        Process process = pb.start();
        String out = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        if (!process.waitFor(60, TimeUnit.SECONDS)) {
            process.destroyForcibly();
            throw new AssertionError("包里的宿主扫描内置 skill 超时：" + out);
        }
        assertEquals(0, process.exitValue(), "包里的宿主扫描内置 skill 失败：" + out);
        int namesAt = out.indexOf("NAMES\n");
        int blockAt = out.indexOf("\nBLOCK\n");
        assertTrue(namesAt >= 0 && blockAt > namesAt, "包里的宿主没吐出 skill 名单：" + out);
        Set<String> found = new TreeSet<>();
        for (String line : out.substring(namesAt + "NAMES\n".length(), blockAt).split("\n")) {
            String name = line.trim();
            if (!name.isEmpty()) {
                found.add(name);
            }
        }
        String block = out.substring(blockAt + "\nBLOCK\n".length());
        assertEquals(repo, found, "包里的宿主认出来的内置 skill 和仓库不一致（这 8 个才是桌面上真能用的）：");
        assertTrue(block.contains("## Skills"),
                "系统提示里那段「## Skills」没有出来 —— 模型还是不知道自己有什么本事");
        for (String name : repo) {
            assertTrue(block.contains(name), "系统提示里没有这个 skill：" + name);
        }
        Files.deleteIfExists(script);

        // 3) 包里的 src 要和仓库一样（防拿旧包上传）
        Map<String, String> repoSrc = hashes(ROOT.resolve("zhiqu-cli").resolve("src"));
        Map<String, String> packedSrc = hashes(PACKED_CLI.resolve("src"));
        assertEquals(repoSrc.keySet(), packedSrc.keySet(), "包里的 src 和仓库不是一套 —— 拿旧包上传了");
        for (Map.Entry<String, String> e : repoSrc.entrySet()) {
            assertEquals(e.getValue(), packedSrc.get(e.getKey()),
                    "包里的这个文件和仓库不一样（拿旧包上传了？）：zhiqu-cli/" + e.getKey());
        }
    }

    /** 一层 skill 目录名（八个：code-audit / codebase-tour / commit / debug / perf / refactor / security-review / test-first）。 */
    private static Set<String> skillDirs(Path base) throws Exception {
        Set<String> out = new TreeSet<>();
        if (!Files.isDirectory(base)) {
            return out;
        }
        try (Stream<Path> dirs = Files.list(base)) {
            for (Path d : dirs.toList()) {
                if (Files.isDirectory(d)) {
                    out.add(d.getFileName().toString());
                }
            }
        }
        return out;
    }

    /** 目录里每个文件的 sha256（相对路径 → 哈希）。 */
    private static Map<String, String> hashes(Path base) throws Exception {
        Map<String, String> out = new TreeMap<>();
        if (!Files.isDirectory(base)) {
            return out;
        }
        List<Path> files = new ArrayList<>();
        try (Stream<Path> walk = Files.walk(base)) {
            walk.filter(Files::isRegularFile).forEach(files::add);
        }
        for (Path f : files) {
            String rel = base.relativize(f).toString().replace('\\', '/');
            out.put(rel, HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(f))));
        }
        return out;
    }
}
