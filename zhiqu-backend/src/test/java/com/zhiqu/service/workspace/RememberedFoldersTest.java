package com.zhiqu.service.workspace;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class RememberedFoldersTest {
    @TempDir
    Path home;

    @Test
    @DisplayName("以前开过的文件夹还在：应用索引和本机工作区设置都认；家目录和没有记录的不认")
    void 找回以前的文件夹() throws Exception {
        Path project = Files.createDirectories(home.resolve("work").resolve("physics").resolve(".zhiqu"));
        Path projectRoot = project.getParent();
        Path zhiqu = Files.createDirectories(home.resolve(".zhiqu"));
        Files.writeString(zhiqu.resolve("app-sessions.json"), """
                {"version":1,"sessions":{"app-3":{"root":"%s","at":"2026-12-01T00:00:00Z"}}}
                """.formatted(projectRoot.toString().replace("\\", "\\\\")));
        Files.createDirectories(home.resolve("empty-project"));
        Files.writeString(zhiqu.resolve("workspace-state.json"), """
                {"mode":"READ","root":"%s"}
                """.formatted(home.resolve("empty-project").toString().replace("\\", "\\\\")));
        List<String> found = RememberedFolders.list(home);
        assertEquals(List.of(projectRoot.toRealPath().toString()), found);
        assertTrue(RememberedFolders.list(home.resolve("missing")).isEmpty());
    }
}
