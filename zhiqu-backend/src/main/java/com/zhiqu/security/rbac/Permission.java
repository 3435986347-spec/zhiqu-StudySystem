package com.zhiqu.security.rbac;

import java.util.EnumSet;
import java.util.Locale;
import java.util.Set;

/**
 * 平台与多租户 Workspace 细粒度权限枚举（为团队协作与企业版 RBAC/ABAC 演进建立统一策略源）。
 */
public enum Permission {
    PLATFORM_ADMIN,
    WORKSPACE_READ,
    WORKSPACE_WRITE,
    WORKSPACE_MANAGE_MEMBERS,
    WORKSPACE_BILLING;

    public static Set<Permission> permissionsForWorkspaceRole(String role) {
        if (role == null) {
            return EnumSet.noneOf(Permission.class);
        }
        return switch (role.trim().toUpperCase(Locale.ROOT)) {
            case "OWNER" -> EnumSet.of(WORKSPACE_READ, WORKSPACE_WRITE, WORKSPACE_MANAGE_MEMBERS, WORKSPACE_BILLING);
            case "ADMIN" -> EnumSet.of(WORKSPACE_READ, WORKSPACE_WRITE, WORKSPACE_MANAGE_MEMBERS);
            case "EDITOR" -> EnumSet.of(WORKSPACE_READ, WORKSPACE_WRITE);
            case "VIEWER" -> EnumSet.of(WORKSPACE_READ);
            default -> EnumSet.noneOf(Permission.class);
        };
    }
}
