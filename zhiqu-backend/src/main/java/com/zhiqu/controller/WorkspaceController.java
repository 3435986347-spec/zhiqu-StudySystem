package com.zhiqu.controller;

import com.zhiqu.common.BusinessException;
import com.zhiqu.common.Result;
import com.zhiqu.security.LocalRequest;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.workspace.WorkspaceFolderDialog;
import com.zhiqu.service.workspace.WorkspaceRegistry;
import com.zhiqu.service.workspace.LocalSessionIndex;
import com.zhiqu.service.workspace.RememberedFolders;
import com.zhiqu.service.workspace.WorkspaceService;
import com.zhiqu.service.workspace.WorkspaceSettingsStore;
import com.zhiqu.service.ai.LocalSessionHistory;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 代码工作区的只读接口。
 *
 * <h2>为什么是管理员限定</h2>
 *
 * <p>工作区是<b>机器级</b>资源，不像 Notebook 那样属于某个用户 —— 它是这台电脑上的一个文件夹。
 * 多用户实例上，一个人开的工作区会被所有登录用户读到。
 *
 * <p>绑回环那条把可达范围限制在本机，但「本机上的哪个账号」仍然是个问题。
 * 开启工作区本来就要在那台机器上改 {@code application.yml}（配根目录<b>且</b>绑回环），
 * 能做这件事的就是机器主人 —— 所以这里不加「要不要限管理员」的开关，
 * 少一个开关就少一种配错的方式。单机自用时把自己提成管理员是一次性动作。
 *
 * <p>注意 {@code AdminAuthorizationTest} 会扫 {@code AdminController} 里的每个映射，
 * 这个控制器不在那个范围内 —— 所以本文件的三个映射由 {@code WorkspaceControllerGuardTest} 单独盯。
 */
@RestController
@RequestMapping("/api/workspace")
public class WorkspaceController {

    private final WorkspaceRegistry workspaces;
    private final WorkspaceFolderDialog folderDialog;
    private final HttpServletRequest request;
    private final LocalSessionHistory sessionHistory;

    public WorkspaceController(WorkspaceRegistry workspaces, WorkspaceFolderDialog folderDialog, HttpServletRequest request,
                               LocalSessionHistory sessionHistory) {
        this.workspaces = workspaces;
        this.folderDialog = folderDialog;
        this.request = request;
        this.sessionHistory = sessionHistory;
    }

    /**
     * 每个接口的第一句。登录的用户都能用（第一百一十五轮，用户要的），但只认这台电脑上发来的请求，
     * 而且只在本机的部署上：读写的是后端所在电脑的磁盘。理由见 {@link LocalRequest}。
     */
    private void requireLocal() {
        if (!workspaces.localDiskAllowed() || !LocalRequest.isLocal(request)) {
            throw new BusinessException("代码工作区只能在本机使用（桌面应用、本机跑的网页）");
        }
    }

    /**
     * 切档位这几个接口。服务器上（打开了 hosted-enabled）谁都能切自己的：没有文件夹，只生成到产物，Host 是公开的域名。
     * 本机的后端还是只认本机的请求：不然陌生网页注册个账号就能开档位，在用户电脑上跑命令。
     */
    private void requireTierAccess() {
        if (!workspaces.artifactOnly()) {
            requireLocal();
        }
    }

    /** 这个账号自己的那一份：档位和文件夹分账号 */
    private WorkspaceService workspace() {
        return workspaces.service(SecurityUtils.getCurrentUserId());
    }

    /**
     * 工作区当前是什么状态 —— 前端据此决定显不显示这一块。
     *
     * <p>没开的时候<b>也要如实说明原因</b>：用户在配置里写了 mode 却看不到工作区时，
     * 必须能知道是哪一条前置没满足，而不是以为功能坏了。
     */
    /**
     * 当前选中文件夹里的本机会话（命令行和应用写在 .zhiqu/setup.json）。不读别的目录，也不读记录正文。
     */
    /**
     * 这台电脑上以前开过、里面还有聊天记录的文件夹。只认本机的请求，生产网站上没有这份磁盘。
     */
    @GetMapping("/remembered-folders")
    public Result<Map<String, Object>> rememberedFolders() {
        requireLocal();
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("folders", RememberedFolders.list(java.nio.file.Path.of(System.getProperty("user.home"))));
        return Result.success(row);
    }

    @GetMapping("/local-sessions")
    public Result<Map<String, Object>> localSessions(@RequestParam(required = false) String root) {
        requireLocal();
        java.nio.file.Path path = resolveSessionRoot(root);
        Map<String, Object> row = new LinkedHashMap<>();
        String folder = "";
        if (path != null && path.getFileName() != null) folder = path.getFileName().toString();
        row.put("path", path == null ? "" : path.toString());
        row.put("folder", folder);
        row.put("sessions", LocalSessionIndex.read(path));
        return Result.success(row);
    }

    /**
     * 点开文件夹里的一段对话时读原文。和索引一样只认本机的请求，并且不跟出这个文件夹。
     */
    @GetMapping("/local-session")
    public Result<Map<String, Object>> localSession(@RequestParam(required = false) String root,
                                                     @RequestParam(required = false) String id) {
        requireLocal();
        java.nio.file.Path path = resolveSessionRoot(root);
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", id == null ? "" : id);
        LocalSessionIndex.Transcript transcript = LocalSessionIndex.readTranscriptTail(path, id);
        row.put("messages", transcript.messages());
        row.put("earlier", transcript.earlier());
        return Result.success(row);
    }

    /** 只删除用户已选过的本机文件夹中的一条聊天；锁与文件边界由同一份 CLI 实现复核。 */
    @DeleteMapping("/local-session")
    public Result<Map<String, Object>> deleteLocalSession(@RequestParam(required = false) String root,
                                                        @RequestParam(required = false) String id) {
        requireLocal();
        if (id == null || !id.matches("[A-Za-z0-9_-]{1,64}")) throw new BusinessException("聊天记录无效，请刷新后重试");
        java.nio.file.Path path;
        try {
            java.nio.file.Path asked = resolveSessionRoot(root);
            if (asked == null) throw new BusinessException("请先选择聊天所在的文件夹");
            path = asked.toRealPath();
            String selected = workspace().currentSelection().root();
            boolean known = selected != null && !selected.isBlank() && java.nio.file.Files.isDirectory(java.nio.file.Path.of(selected))
                    && java.nio.file.Path.of(selected).toRealPath().equals(path);
            if (!known) {
                known = RememberedFolders.list(java.nio.file.Path.of(System.getProperty("user.home"))).contains(path.toString());
            }
            if (!known) throw new BusinessException("请先在本机选择这个文件夹，再删除其中的聊天");
        } catch (java.io.IOException | java.nio.file.InvalidPathException e) {
            throw new BusinessException("聊天所在的文件夹不可用，请重新选择");
        }
        return Result.success(sessionHistory.delete(path, id));
    }

    @GetMapping("/status")
    public Result<Map<String, Object>> status() {
        requireTierAccess();
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("enabled", workspace().access().enabled());
        row.put("mode", workspace().access().effectiveMode().name());
        row.put("configuredMode", workspace().access().configuredMode().name());
        row.put("root", workspace().access().root() == null ? "" : workspace().access().root().toString());
        row.put("reason", workspace().access().refusalReason());
        return Result.success(row);
    }

    /**
     * 当前的选择与实际状态 —— 界面的工作区设置面板据此渲染。
     *
     * <p>{@code selectedMode/selectedRoot} 是用户<b>选的</b>（持久化的那份），
     * {@code effectiveMode} 是<b>实际生效的</b>。二者可能不同：选了 EXEC 但没绑回环时，
     * effective 是 OFF，{@code reason} 说明为什么。前端把这个差异显示出来，用户才不会
     * 以为「我明明开了却没用」。
     */
    @GetMapping("/settings")
    public Result<Map<String, Object>> settings() {
        requireTierAccess();
        WorkspaceSettingsStore.Settings sel = workspace().currentSelection();
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("selectedMode", sel.mode());
        row.put("selectedRoot", sel.root() == null ? "" : sel.root());
        row.put("effectiveMode", workspace().access().effectiveMode().name());
        row.put("enabled", workspace().access().enabled());
        row.put("root", workspace().access().root() == null ? "" : workspace().access().root().toString());
        row.put("reason", workspace().access().refusalReason());
        row.put("loopback", workspaces.loopbackBound());
        row.put("modes", List.of("OFF", "READ", "WRITE", "EXEC"));
        row.put("artifactMode", workspace().access().artifactMode());
        row.put("artifactOnly", workspaces.artifactOnly());
        return Result.success(row);
    }

    /**
     * 切换档位 / 根目录，并持久化。切换本身只认本机的请求 + 回环 —— 公网上一律拒绝，
     * 免得有人以为在服务器上点一下就把本机文件读取接口打开了（实际打不开，但不该给这个入口）。
     */
    @PutMapping("/settings")
    public Result<Map<String, Object>> updateSettings(@RequestBody Map<String, Object> body) throws java.io.IOException {
        requireTierAccess();
        if (!workspaces.artifactOnly() && !workspaces.loopbackBound()) {
            throw new BusinessException("工作区只能在绑定回环地址的本机实例上开启（当前不是回环）");
        }
        String mode = body.get("mode") == null ? "OFF" : String.valueOf(body.get("mode"));
        // 服务器上没有文件夹：写了什么都不存，免得这份设置看着像选过服务器上的目录
        String root = workspaces.artifactOnly() || body.get("root") == null ? "" : String.valueOf(body.get("root"));
        workspace().applySettings(mode, root);
        return settings();
    }

    /**
     * 弹系统的文件夹选择框（第一百零五轮），等用户选完才回。只认本机的请求 + 回环：框弹在跑后端的这台电脑上，
     * 不是回环就是别人的服务器，弹了也没人看得见，还会卡住一个请求线程。
     */
    @PostMapping("/pick-folder")
    public Result<Map<String, Object>> pickFolder(@RequestBody(required = false) Map<String, Object> body) {
        requireLocal();
        if (!workspaces.loopbackBound()) {
            throw new BusinessException("选文件夹只在绑定回环地址的本机实例上可用");
        }
        WorkspaceFolderDialog.Pick pick = folderDialog.pick(body == null || body.get("start") == null ? "" : String.valueOf(body.get("start")));
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("path", pick.path());
        row.put("cancelled", pick.cancelled());
        row.put("unavailable", pick.unavailable());
        return Result.success(row);
    }

    /**
     * 文件夹浏览器：列一个目录下的子目录，供选择根目录用。只认本机的请求 + 回环。
     *
     * <p>只列目录名、不碰文件内容。它独立于工作区根（你正是要用它挑那个根），
     * 所以能浏览工作区之外 —— 正因如此才把它锁在回环 + 本机请求后面。
     */
    @GetMapping("/browse")
    public Result<Map<String, Object>> browse(@RequestParam(required = false) String path) {
        requireLocal();
        if (!workspaces.loopbackBound()) {
            throw new BusinessException("文件夹浏览只在绑定回环地址的本机实例上可用");
        }
        WorkspaceService.Browse browse = workspace().browseDirectories(path);
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("path", browse.path());
        row.put("parent", browse.parent());
        row.put("truncated", browse.truncated());
        row.put("dirs", browse.dirs().stream().map(d -> {
            Map<String, Object> one = new LinkedHashMap<>();
            one.put("name", d.name());
            one.put("path", d.path());
            return one;
        }).toList());
        return Result.success(row);
    }

    /** 列目录。{@code truncated} 要透传 —— 500 条和「至少 500 条」是两回事。 */
    @GetMapping("/files")
    public Result<Map<String, Object>> files(@RequestParam(required = false) String path) {
        requireLocal();
        WorkspaceService.Listing listing = workspace().listing(path == null ? "" : path);
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("truncated", listing.truncated());
        row.put("entries", listing.entries().stream().map(e -> {
            Map<String, Object> one = new LinkedHashMap<>();
            one.put("path", e.path());
            one.put("directory", e.directory());
            one.put("size", e.size());
            one.put("readable", e.readable());
            return one;
        }).toList());
        return Result.success(row);
    }

    @GetMapping("/file")
    public Result<Map<String, Object>> file(@RequestParam String path) {
        requireLocal();
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("path", path);
        row.put("content", workspace().read(path));
        return Result.success(row);
    }

    /** 关键词搜索。{@code truncated} 一定要透传到前端 —— 「80 条」和「至少 80 条」是两回事。 */
    @GetMapping("/search")
    public Result<Map<String, Object>> search(@RequestParam String query,
                                              @RequestParam(required = false) String path) {
        requireLocal();
        WorkspaceService.SearchResult result = workspace().search(query, path == null ? "" : path);
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("truncated", result.truncated());
        row.put("filesScanned", result.filesScanned());
        row.put("hits", result.hits().stream().map(h -> {
            Map<String, Object> hit = new LinkedHashMap<>();
            hit.put("path", h.path());
            hit.put("line", h.line());
            hit.put("text", h.text());
            return hit;
        }).toList());
        return Result.success(row);
    }

    /** 索引和正文共用：没给路径就用当前工作区；给了就必须是本机上存在的绝对路径。 */
    private java.nio.file.Path resolveSessionRoot(String root) {
        java.nio.file.Path path = workspace().access().root();
        if (root != null && !root.isBlank()) {
            java.nio.file.Path asked = java.nio.file.Path.of(root);
            path = asked.isAbsolute() && java.nio.file.Files.isDirectory(asked) ? asked : null;
        }
        return path;
    }
}
