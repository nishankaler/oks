-- Use full viewport coordinates, independent of the player's top bar or safe area.
local service = game:GetService("UserInputService")
local input = service:CreateVirtualInput()
if not input then return "Playtest input unavailable in this Roblox Studio version." end
input.ScreenInsets = Enum.ScreenInsets.None
local size = workspace.CurrentCamera.ViewportSize
local function position(item)
    return Vector2.new(math.min(size.X-1, item.x*size.X), math.min(size.Y-1, item.y*size.Y))
end
if point.buttons then
    local failure
    for i, event in ipairs(point.buttons) do
        -- Let Roblox apply the last event before checking the next button state.
        if i > 1 then game:GetService("RunService").RenderStepped:Wait() end
        local button = Enum.UserInputType[event.button]
        if service:IsMouseButtonPressed(button) ~= event.down then
            local ok, err = pcall(input.SendMouseButton, input, position(event), button, event.down)
            if not ok then failure = tostring(err) end
        end
    end
    return failure or "ok"
end
-- Roblox rejects input over its system buttons. Hovering one is harmless.
if point.wheel then
    pcall(input.SendPointerAction, input, position(point), {Wheel = point.wheel})
elseif service.MouseBehavior ~= Enum.MouseBehavior.Default then
    pcall(input.SendMouseDelta, input, Vector2.new(point.dx*size.X, point.dy*size.Y))
else
    pcall(input.SendMousePosition, input, position(point))
end
return "ok"
