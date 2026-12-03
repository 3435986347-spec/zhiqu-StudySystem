package com.zhiqu.service.workspace;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

/**
 * 这台电脑上以前开过、并且里面有聊天记录的文件夹。
 * 新外壳自己的书签是空的时候，这些还在：命令行和应用写的 {@code ~/.zhiqu/app-sessions.json}，
 * 以及本机后端记的 {@code ~/.zhiqu/workspace-state}。
 */
public final class RememberedFolders {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final int LIMIT = 20;

    private RememberedFolders() {
    }

    public static List<String> list(Path home) {
        if (home == null) return List.of();
        Path realHome;
        try {
            realHome = home.toRealPath();
        } catch (IOException e) {
            return List.of();
        }
        LinkedHashSet<String> found = new LinkedHashSet<>();
        addAppSessions(realHome.resolve(".zhiqu").resolve("app-sessions.json"), realHome, found);
        Path stateDir = realHome.resolve(".zhiqu").resolve("workspace-state");
        if (Files.isDirectory(stateDir)) {
            try (var stream = Files.newDirectoryStream(stateDir, "*.json")) {
                for (Path file : stream) addRootField(file, realHome, found);
            } catch (IOException ignored) {
                // 这一份读不了就看下一份
            }
        }
        addRootField(realHome.resolve(".zhiqu").resolve("workspace-state.json"), realHome, found);
        return new ArrayList<>(found);
    }

    private static void addAppSessions(Path file, Path home, LinkedHashSet<String> found) {
        JsonNode tree = read(file);
        JsonNode sessions = tree == null ? null : tree.get("sessions");
        if (sessions == null || !sessions.isObject()) return;
        sessions.fields().forEachRemaining(entry -> {
            if (found.size() >= LIMIT) return;
            JsonNode root = entry.getValue() == null ? null : entry.getValue().get("root");
            if (root != null && root.isTextual()) accept(root.asText(), home, found);
        });
    }

    private static void addRootField(Path file, Path home, LinkedHashSet<String> found) {
        if (found.size() >= LIMIT) return;
        JsonNode tree = read(file);
        JsonNode root = tree == null ? null : tree.get("root");
        if (root != null && root.isTextual()) accept(root.asText(), home, found);
    }

    private static void accept(String raw, Path home, LinkedHashSet<String> found) {
        if (found.size() >= LIMIT || raw == null || raw.isBlank()) return;
        Path path = Path.of(raw);
        if (!path.isAbsolute() || !Files.isDirectory(path)) return;
        Path real;
        try {
            real = path.toRealPath();
        } catch (IOException e) {
            return;
        }
        if (real.equals(home) || home.startsWith(real)) return;
        Path mark = real.resolve(".zhiqu");
        if (!Files.isDirectory(mark)) return;
        try {
            if (!mark.toRealPath().startsWith(real)) return;
        } catch (IOException e) {
            return;
        }
        found.add(real.toString());
    }

    private static JsonNode read(Path file) {
        try {
            if (!Files.isRegularFile(file) || Files.size(file) > 1_000_000) return null;
            return JSON.readTree(file.toFile());
        } catch (IOException e) {
            return null;
        }
    }
}
