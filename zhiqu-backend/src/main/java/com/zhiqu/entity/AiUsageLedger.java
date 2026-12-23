package com.zhiqu.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("ai_usage_ledger")
public class AiUsageLedger {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long userId;
    private String channel;
    private String ownerType;
    private Long modelId;
    private String modelName;
    private Integer promptTokens;
    private Integer completionTokens;
    private Integer cachedTokens;
    private Long estimatedCostMicroCny;
    private Integer estimated;
    private Long conversationId;
    private LocalDateTime createdAt;
}
