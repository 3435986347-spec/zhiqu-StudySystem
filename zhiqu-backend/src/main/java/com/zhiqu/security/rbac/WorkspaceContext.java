package com.zhiqu.security.rbac;

/**
 * 当前请求绑定的多租户 Workspace 上下文（个人账号默认隐式映射至个人专属 Workspace）。
 */
public final class WorkspaceContext {

    public record Snapshot(Long workspaceId, Long userId, String role, boolean personal) {
    }

    private static final ThreadLocal<Snapshot> HOLDER = new ThreadLocal<>();

    private WorkspaceContext() {
    }

    public static void set(Snapshot snapshot) {
        HOLDER.set(snapshot);
    }

    public static Snapshot current() {
        return HOLDER.get();
    }

    public static void clear() {
        HOLDER.remove();
    }
}
