-- Resolve the instance by identity. Paths alone can point at the wrong Part
-- when siblings share a name, or after a collaborator renames an object.
local http = game:GetService("HttpService")
local editor = game:GetService("ScriptEditorService")
local target = game
local function id(obj)
    return obj:GetDebugId(32)
end
for index, key in ipairs(request.keys or {}) do
    local found
    for _, child in ipairs(target:GetChildren()) do
        if id(child) == key then
            found = child
            break
        end
    end
    if not found then return http:JSONEncode({missing=true, depth=index-1}) end
    target = found
end
local function describe(obj)
    return {key=id(obj), name=obj.Name, class=obj.ClassName, count=#obj:GetChildren(), path=obj:GetFullName()}
end
local function trailOf(item)
    local chain = {}
    while item and item ~= game do
        table.insert(chain, 1, {key=id(item), name=item.Name})
        item = item.Parent
    end
    return chain
end
if request.action == "camera" then
    local camera = workspace.CurrentCamera.CFrame
    local look = camera.LookVector
    local hit = workspace:Raycast(camera.Position, look * 10000)
    local distance = hit and hit.Distance or 32
    local center = camera.Position + look * distance
    return http:JSONEncode({
        center={center.X, center.Y, center.Z}, distance=distance,
        yaw=math.deg(math.atan2(-look.X,-look.Z)), pitch=-math.deg(math.asin(look.Y))
    })
end
if request.action == "bounds" then
    if not target:IsA("BasePart") or target:IsA("Terrain") or not target:IsDescendantOf(workspace) then
        return http:JSONEncode({hint="Click a part to show handles"})
    end
    if target.Locked then return http:JSONEncode({hint="This part is locked in Studio"}) end
    local camera = workspace.CurrentCamera
    return http:JSONEncode({
        path=target:GetFullName(), camera={camera.CFrame:GetComponents()}, fov=camera.FieldOfView,
        Position=tostring(target.Position), Size=tostring(target.Size), Orientation=tostring(target.Orientation)
    })
end
if request.action == "pick" or request.action == "place" then
    local camera = workspace.CurrentCamera
    local size = camera.ViewportSize
    local origin = camera.CFrame
    if request.eye then
        origin = CFrame.lookAt(Vector3.new(table.unpack(request.eye)), Vector3.new(table.unpack(request.center)))
    end
    local half = math.tan(math.rad(camera.FieldOfView) / 2)
    local direction = Vector3.new((2 * request.x - 1) * half * size.X / size.Y, (1 - 2 * request.y) * half, -1)
    local hit = workspace:Raycast(origin.Position, origin:VectorToWorldSpace(direction.Unit) * 10000)
    if not hit then return http:JSONEncode({miss=true}) end
    if request.action == "place" then
        local child = Instance.new("Part")
        child.Anchored = true
        local index = 1
        while workspace:FindFirstChild(child.Name) do
            index += 1
            child.Name = "Part" .. index
        end
        -- Project the half extents onto the hit normal to rest on sloped surfaces too.
        local n = hit.Normal
        local clearance = Vector3.new(math.abs(n.X), math.abs(n.Y), math.abs(n.Z)):Dot(child.Size) / 2
        child.Position = hit.Position + n * clearance
        child.Parent = workspace
        return http:JSONEncode({trail=trailOf(child), path=child:GetFullName()})
    end
    return http:JSONEncode({trail=trailOf(hit.Instance)})
end
if request.action == "remove" then
    assert(target:IsA("Part") and target.Parent == workspace and #target:GetChildren() == 0, "Only an empty workspace part can be removed here.")
    target:Destroy()
    return http:JSONEncode({removed=true})
end
if request.action == "scripts" then
    local rows = {}
    local total = 0
    local query = string.lower(request.filter or "")
    for _, root in ipairs({"ServerScriptService","ServerStorage","ReplicatedStorage","ReplicatedFirst","StarterPlayer","StarterPack","StarterGui","Workspace","Lighting","SoundService","Teams"}) do
        local service = game:FindFirstChild(root)
        if service then
            for _, item in ipairs(service:GetDescendants()) do
                if item:IsA("LuaSourceContainer") and string.find(string.lower(item:GetFullName()),query,1,true) then
                    total += 1
                    if total > request.offset and total <= request.offset + 60 then
                        local script = describe(item)
                        script.trail = trailOf(item)
                        table.insert(rows, script)
                    end
                end
            end
        end
    end
    return http:JSONEncode({rows=rows,total=total})
end
local function valueOf(value)
    local kind = typeof(value)
    if kind == "Color3" then return "#" .. value:ToHex() end
    if kind == "boolean" or kind == "number" or kind == "string" then return value end
    return tostring(value)
end
local function change()
    if request.action == "create" then
        assert(table.find({"Folder","Model","Part","SpawnLocation","Script","LocalScript","ModuleScript","ScreenGui","Frame","TextLabel","TextButton","RemoteEvent","Sound","PointLight"},request.class), "Unsupported class")
        assert(request.name ~= "" and not target:FindFirstChild(request.name), "Choose a unique name.")
        local child = Instance.new(request.class)
        child.Name = request.name
        if child:IsA("BasePart") then
            child.Anchored = true
            child.Position = Vector3.new(0,5,0)
        end
        child.Parent = target
    elseif request.action == "source" then
        assert(target:IsA("LuaSourceContainer"), "Choose a script.")
        editor:UpdateSourceAsync(target, function(old)
            assert(old == request.before, "Source changed in Studio. Copy your draft and reload before saving.")
            return request.value
        end)
    elseif request.action == "property" then
        local key = request.property
        assert(key ~= "Source" and key ~= "Parent" and key ~= "ClassName", "Read-only property")
        if request.transform then
            assert(target:IsA("BasePart") and not target.Locked and target:IsDescendantOf(workspace), "Select an unlocked part in Workspace.")
        end
        local old = target[key]
        assert(valueOf(old) == request.before, "Property changed in Studio. Refresh first.")
        local kind = typeof(old)
        local value = request.value
        if kind == "Color3" then
            value = Color3.fromHex(value)
        elseif kind == "UDim2" then
            local parts = string.split(string.gsub(value, "[{}]", ""), ",")
            assert(#parts == 4, "Use X scale, X offset, Y scale, Y offset.")
            for i, n in ipairs(parts) do parts[i] = assert(tonumber(n), "Invalid dimension") end
            value = UDim2.new(table.unpack(parts))
        elseif kind == "Vector3" or kind == "Vector2" then
            local parts = string.split(value, ",")
            assert(#parts == (kind == "Vector3" and 3 or 2), "Use comma-separated coordinates.")
            for i, n in ipairs(parts) do parts[i] = assert(tonumber(n), "Invalid coordinate") end
            value = kind == "Vector3" and Vector3.new(table.unpack(parts)) or Vector2.new(table.unpack(parts))
        elseif kind == "number" then
            value = assert(tonumber(value), "Enter a number.")
        elseif kind == "EnumItem" then
            value = old.EnumType[string.match(value, "[^%.]+$")]
        else
            assert(kind == "boolean" or kind == "string", "Unsupported property.")
        end
        target[key] = value
    elseif request.action == "select" then
        game:GetService("Selection"):Set({target})
    end
end
if request.action then change() end
local result = describe(target)
result.children = {}
result.properties = {}
local children = target:GetChildren()
if target == game then
    local priority = {Workspace=1, Players=2, Lighting=3, ReplicatedFirst=4, ReplicatedStorage=5, ServerScriptService=6, ServerStorage=7, StarterGui=8, StarterPack=9, StarterPlayer=10, Teams=11, SoundService=12}
    table.sort(children,function(a,b)
        return (priority[a.ClassName] or 99) < (priority[b.ClassName] or 99)
    end)
end
local offset = request.offset or 0
local query = string.lower(request.filter or "")
local matches = 0
for _, child in ipairs(children) do
    if string.find(string.lower(child.Name .. " " .. child.ClassName),query,1,true) then
        matches += 1
        if matches > offset and matches <= offset + 100 then
            table.insert(result.children,describe(child))
        end
    end
end
result.total = matches
if target ~= game then
    if target:IsA("BasePart") or (target:IsA("Model") and target ~= workspace) then
        local pos = target:GetPivot().Position
        local size = target:IsA("Model") and target:GetExtentsSize() or target.Size
        result.focus = {pos.X, pos.Y, pos.Z}
        result.distance = math.max(5, size.Magnitude * 1.3)
    end
    if not request.compact and target:IsA("LuaSourceContainer") then result.source = editor:GetEditorSource(target) end
    for _, key in ipairs({"Name","Anchored","CanCollide","CanTouch","CanQuery","CastShadow","Position","Orientation","Size","Color","Material","Transparency","Reflectance","Enabled","Visible","Text","TextSize","TextColor3","BackgroundColor3","BackgroundTransparency","Image","Brightness","ClockTime","Range","Volume","Looped","Value","DisplayOrder","ZIndex","WalkSpeed","JumpPower"}) do
        local ok, value = pcall(function() return target[key] end)
        if ok and value ~= nil then
            local kind = typeof(value)
            local field = {key=key,value=valueOf(value),kind=kind}
            if kind == "EnumItem" then
                field.options = {}
                for _, option in ipairs(value.EnumType:GetEnumItems()) do table.insert(field.options,option.Name) end
            end
            table.insert(result.properties,field)
        end
    end
end
return http:JSONEncode(result)
