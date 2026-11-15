-- MH Resolve Bridge inspector v1
-- Called only by an explicit Inspector button. Nothing executes during rendering.
local node, cli, workspace = @@NODE@@, @@CLI@@, @@WORKSPACE@@
local mh, node_dir = @@MH@@, @@NODE_DIR@@

local function quote(value)
    return "'" .. tostring(value):gsub("'", "'\\''") .. "'"
end

local function json_string(value)
    assert(type(value) == 'string', 'Hotion Harness Bridge: missing Inspector identity')
    return '"' .. value:gsub('[%z\1-\31\\"]', function(c)
        if c == '\\' then return '\\\\' end
        if c == '"' then return '\\"' end
        return string.format('\\u%04x', string.byte(c))
    end) .. '"'
end

return function(request)
    assert(type(request) == 'table', '请从 Hotion Harness Bridge 检查器按钮打开。')
    assert(request.action == 'edit' or request.action == 'more', 'Hotion Harness Bridge: unknown action')
    local fields = {}
    for _, key in ipairs({'action', 'workspaceKey', 'sourceId', 'bindingId'}) do
        fields[#fields + 1] = json_string(key) .. ':' .. json_string(request[key])
    end
    local payload = '{' .. table.concat(fields, ',') .. '}'
    local command = 'PATH=' .. quote(node_dir) .. ':"$PATH" MH_BRIDGE_MH=' .. quote(mh) .. ' ' .. quote(node) .. ' ' .. quote(cli) .. ' inspector-action --workspace ' .. quote(workspace) .. ' --json ' .. quote(payload)
    -- The controller opens public MH or the Bridge window. This UI callback
    -- never waits on Resolve or MH, and never renders/synchronizes a video.
    os.execute(command .. ' >/dev/null 2>&1 &')
end
