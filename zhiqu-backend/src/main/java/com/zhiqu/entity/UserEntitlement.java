package com.zhiqu.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDate;
import java.time.LocalDateTime;

@Data
@TableName("user_entitlement")
public class UserEntitlement {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long userId;
    private String planTier;
    private Long monthlySystemTokenQuota;
    private Long dailySystemTokenQuota;
    private Long bonusSystemTokens;
    private LocalDate periodStart;
    private LocalDate periodEnd;
    private String status;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
