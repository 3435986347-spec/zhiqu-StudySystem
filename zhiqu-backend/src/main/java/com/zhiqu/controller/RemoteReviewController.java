package com.zhiqu.controller;

import com.zhiqu.common.Result;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.ai.RemoteReviewRepository;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 跨设备只读项目审阅视图：所有查询收口至 {@link RemoteReviewRepository}，Web 层零裸 SQL。
 */
@RestController
@RequestMapping("/api/ai/remote-review")
public class RemoteReviewController {

    private final RemoteReviewRepository repository;

    public RemoteReviewController(RemoteReviewRepository repository) {
        this.repository = repository;
    }

    @GetMapping("/notebooks")
    public Result<List<Map<String, Object>>> listCrossDeviceNotebooks() {
        return Result.success(repository.listFolderNotebooks(SecurityUtils.getCurrentUserId()));
    }

    @GetMapping("/notebooks/{notebookId}")
    public Result<Map<String, Object>> inspectNotebookReadOnly(@PathVariable Long notebookId) {
        return Result.success(repository.findNotebookWithPendingDrafts(SecurityUtils.getCurrentUserId(), notebookId));
    }
}
