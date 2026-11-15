-- Motion Harness legacy entry forwarder v1
-- Explicit button callbacks only; image evaluation never executes this file.
local helper, config, workspace = @@HELPER@@, @@CONFIG@@, @@WORKSPACE@@
local function quote(value)
    return "'" .. tostring(value):gsub("'", "'\\''") .. "'"
end
local function json_string(value)
    assert(type(value) == 'string', 'Missing legacy entry identity')
    return '"' .. value:gsub('[%z\1-\31\\"]', function(c)
        if c == '\\' then return '\\\\' end
        if c == '"' then return '\\"' end
        return string.format('\\u%04x', string.byte(c))
    end) .. '"'
end
local function clicked_target()
    local application = Resolve()
    local manager = application and application:GetProjectManager()
    local project = manager and manager:GetCurrentProject()
    local timeline = project and project:GetCurrentTimeline()
    assert(timeline and not project:IsRenderingInProgress())
    local video = nil
    for _, item in ipairs(timeline:GetSelectedClips() or {}) do
        if string.lower(item:GetType() or '') == 'video' then assert(video == nil); video = item end
    end
    assert(video)
    return { projectId = project:GetUniqueId(), timelineId = timeline:GetUniqueId(), itemId = video:GetUniqueId() }
end
return function(request)
    local ok, clicked = pcall(clicked_target)
    local again_ok, again = pcall(clicked_target)
    ok = ok and again_ok and clicked.projectId == again.projectId
        and clicked.timelineId == again.timelineId and clicked.itemId == again.itemId
        and type(request) == 'table' and (request.action == 'edit' or request.action == 'more')
    if ok then
        for _, key in ipairs({'workspaceKey', 'sourceId', 'bindingId'}) do
            if type(request[key]) ~= 'string' or request[key] == '' then ok = false end
        end
    end
    local action, payload = 'legacy', nil
    if ok then
        local fields = {'"workspace":' .. json_string(workspace)}
        for _, key in ipairs({'action', 'workspaceKey', 'sourceId', 'bindingId'}) do
            fields[#fields + 1] = json_string(key) .. ':' .. json_string(request[key])
        end
        fields[#fields + 1] = '"clicked":{"projectId":' .. json_string(clicked.projectId)
            .. ',"timelineId":' .. json_string(clicked.timelineId) .. ',"itemId":' .. json_string(clicked.itemId) .. '}'
        payload = '{' .. table.concat(fields, ',') .. '}'
    else
        action = 'error'
        payload = '{"workspace":' .. json_string(workspace)
            .. ',"code":"SELECTION_UNAVAILABLE","message":"无法确认当前所选片段，请只选择一个 MotionHarness 片段后重试。"}'
    end
    os.execute(quote(helper) .. ' --config ' .. quote(config) .. ' --action ' .. quote(action)
        .. ' --request ' .. quote(payload) .. ' >/dev/null 2>&1 &')
end
