package com.zhiqu.security.rbac;

import com.zhiqu.common.BusinessException;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.AdminGuard;
import org.aspectj.lang.annotation.Aspect;
import org.aspectj.lang.annotation.Before;
import org.springframework.stereotype.Component;

/**
 * 声明式 RBAC 切面：集中拦截 {@link RequirePermission}，同时保持与既有 {@link AdminGuard} 一致的权限校验语义。
 */
@Aspect
@Component
public class DeclarativeRbacAspect {

    private final AdminGuard adminGuard;

    public DeclarativeRbacAspect(AdminGuard adminGuard) {
        this.adminGuard = adminGuard;
    }

    @Before("@annotation(requirePermission)")
    public void enforce(RequirePermission requirePermission) {
        Long userId = SecurityUtils.getCurrentUserId();
        Permission required = requirePermission.value();
        if (required == Permission.PLATFORM_ADMIN) {
            adminGuard.requireAdmin(userId);
            return;
        }
        WorkspaceContext.Snapshot ctx = WorkspaceContext.current();
        if (ctx == null || !Permission.permissionsForWorkspaceRole(ctx.role()).contains(required)) {
            throw new BusinessException("无权限执行当前工作区操作：" + required.name());
        }
    }
}
