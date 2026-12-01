# zhiqu Harness Upgrade Plan

## Overview
Systematic audit of zhiqu harness against top competitors to identify gaps and prioritize improvements for maximum task success rate, reliability, and safety.

**Competitors analyzed:**
1. Claude Code
2. Codex CLI
3. Gemini CLI
4. Aider
5. OpenHands
6. SWE-agent

## Current zhiqu Harness Architecture Analysis

### 1. Main Loop (`src/agent.js`)
- **Three permission levels**: `plan` (read-only), `ask` (confirm each write/command), `auto` (fully automatic)
- **Tool dispatch**: Only tools offered in current mode can be executed
- **Loop safety**: Model cannot call tools not offered, preventing injection attacks
- **Main loop logic**: User message → Model → Tools → Model → ... → Response
- **Token management**: Automatic compression at ~80% window usage

### 2. Tool System (`src/tools/`)
- **Local tools**: `list_files`, `read_file`, `search`, `write_file`, `edit_file`, `apply_patch`, `delete_file`, `shell`
- **Remote tools**: Wiki search, task management, memory access
- **MCP integration**: Model Context Protocol support
- **Skill system**: Progressive disclosure of skill content
- **Sandboxing**: macOS Seatbelt, Linux bubblewrap, Windows whitelist

### 3. Prompt Engineering (`src/prompt.js`)
- **System message**: Pinned goal, user's original request, environment info
- **Environment block**: Root dir, workspace name, mode, commands available
- **Skills integration**: Names and descriptions only, full content loaded on demand

### 4. Compression System (`src/compact.js`)
- **Automatic compression**: At ~80% context window usage
- **Structured summaries**: Goals, decisions, changed files, todos, key points
- **User quotes preservation**: Original user statements preserved verbatim
- **Tool output elision**: Old large tool outputs replaced with placeholders
- **Scrollable summaries**: Chunked approach for very long conversations

### 5. Permission/Sandbox (`src/tools/sandbox.js`)
- **System sandbox**: macOS Seatbelt, Linux bubblewrap
- **Windows fallback**: Command whitelist
- **Network control**: `on` (default), `local` (localhost only), `off` (no network)
- **Workspace isolation**: Can't read home directory, `.env`, `.pem`, `id_rsa` files
- **Path validation**: No `../`, absolute paths, symlinks outside workspace

### 6. Sub-agents (`src/subagents.js`)
- **Parallel processing**: Up to 3 concurrent sub-agents
- **Agent types**: `explorer` (read-only), `worker` (same mode as parent)
- **Token budget**: 2M tokens total per turn for all sub-agents
- **Depth limit**: Level 1 only (sub-agents can't spawn sub-agents)

### 7. Error Recovery
- **Model retries**: For temporary errors (connection, 5xx, 429, timeout)
- **Tool aliases**: Recognize competitor tool names, suggest correct zhiqu tools
- **Repeated call detection**: Warn at 3 identical calls, refuse at 5, stop at 7
- **Goal verification**: Independent verification of goal achievement claims

## Competitive Analysis

### Claude Code
**Strengths:**
- Tight integration with Claude models
- Sophisticated code understanding
- Strong multi-file editing
- Good context management

**Gaps vs zhiqu:**
- No system sandboxing
- Limited permission levels
- No goal-oriented mode
- Weaker error recovery mechanisms

### Codex CLI / GitHub Copilot CLI
**Strengths:**
- Fast code generation
- Good GitHub integration
- Simple interface

**Gaps vs zhiqu:**
- No local tool execution
- No file system access
- Limited safety controls
- No conversation persistence

### Gemini CLI
**Strengths:**
- Strong multimodal capabilities
- Good code explanation
- Fast response times

**Gaps vs zhiqu:**
- Limited file operations
- No sandboxing
- Weak permission model
- No MCP integration

### Aider
**Strengths:**
- Git-aware editing
- Strong undo/redo
- Good diff management
- Chat with codebase

**Gaps vs zhiqu:**
- No permission levels
- Limited safety sandbox
- No goal verification
- Weaker MCP integration

### OpenHands
**Strengths:**
- Strong safety focus
- Good permission model
- Code review capabilities

**Gaps vs zhiqu:**
- Less sophisticated compression
- Weaker sub-agent system
- Limited MCP support

### SWE-agent
**Strengths:**
- Benchmark-focused
- Strong reproducibility
- Good error handling

**Gaps vs zhiqu:**
- Less user-friendly
- Weaker conversation management
- Limited skill system

## Gap Analysis and Priority Ranking

### Priority 1: High Impact, Low Risk
1. **Enhanced sub-agent coordination** - Improve communication between sub-agents
2. **Better tool alias mapping** - Expand recognition of competitor tool patterns
3. **Improved error messages** - More actionable error guidance for common failures
4. **Enhanced compression heuristics** - Smarter token estimation and summary quality

### Priority 2: Medium Impact, Medium Risk
5. **Advanced preview capabilities** - Better browser automation and 3D rendering
6. **Enhanced MCP tool discovery** - Better categorization and filtering
7. **Skill auto-suggestion** - Suggest relevant skills based on task context
8. **Better parallel execution** - Optimize parallel tool execution patterns

### Priority 3: Lower Impact, Higher Risk
9. **Cross-platform sandbox improvements** - Better Windows sandboxing
10. **Advanced goal verification** - Multi-model verification or test generation
11. **Custom tool definitions** - Allow users to define custom tools
12. **Enhanced benchmarking** - Integration with SWE-bench or similar

## Implementation Roadmap

### ✅ Round 1: Sub-agent Coordination Improvements (已完成)
- **✓ 添加共享内存系统** - 子 agent 间安全的键值存储和锁机制
- **✓ 实现冲突检测** - 自动检测文件重叠和锁冲突  
- **✓ 添加协调建议** - 主 agent 获取优化建议
- **✓ 增强状态监控** - 共享内存状态和冲突报告
- **结果**: 5个新测试通过，无回归，向后兼容

### Round 2: Tool System Enhancements
- Expand tool alias database
- Add tool usage analytics
- Implement tool chaining patterns
- Improve tool error recovery

### Round 3: Compression Optimizations
- Better token estimation algorithms
- Smarter summary chunking
- Preserve more technical details in summaries
- Add compression quality metrics

### Round 4: Preview System Upgrades
- Improve Chrome/WebKit detection
- Better 3D rendering support
- Add screenshot comparison tools
- Enhance page interaction capabilities

## Success Metrics

1. **Task success rate**: Increase in successful goal completions
2. **Error reduction**: Decrease in repeated tool call errors
3. **Compression efficiency**: Better context utilization
4. **User satisfaction**: Reduced manual intervention required
5. **Safety metrics**: No security incidents or data leaks

## Technical Constraints

- **Zero dependencies**: Must maintain no external npm dependencies
- **Java/JS security rules**: Consistency with backend security policies
- **No git push**: Avoid automatic git operations
- **No npm publishing**: Keep changes internal
- **No real API keys**: Use test credentials only

## Next Steps

1. Begin Round 1 implementation
2. Run full test suite after each round
3. Document changes in round summaries
4. Iterate based on test results and user feedback