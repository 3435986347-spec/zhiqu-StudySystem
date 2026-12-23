package com.zhiqu.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.zhiqu.entity.AiUsageLedger;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

@Mapper
public interface AiUsageLedgerMapper extends BaseMapper<AiUsageLedger> {

    @Select("SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) FROM ai_usage_ledger "
            + "WHERE user_id = #{userId} AND owner_type = #{ownerType} AND created_at >= #{since}")
    long sumTokensSince(@Param("userId") Long userId,
                        @Param("ownerType") String ownerType,
                        @Param("since") LocalDateTime since);

    @Select("SELECT channel, owner_type AS ownerType, COUNT(*) AS calls, "
            + "COALESCE(SUM(prompt_tokens), 0) AS promptTokens, "
            + "COALESCE(SUM(completion_tokens), 0) AS completionTokens, "
            + "COALESCE(SUM(COALESCE(cached_tokens, 0)), 0) AS cachedTokens, "
            + "COALESCE(SUM(estimated_cost_micro_cny), 0) AS costMicroCny "
            + "FROM ai_usage_ledger WHERE user_id = #{userId} AND created_at >= #{since} "
            + "GROUP BY channel, owner_type")
    List<Map<String, Object>> aggregateByChannelSince(@Param("userId") Long userId,
                                                      @Param("since") LocalDateTime since);
}
