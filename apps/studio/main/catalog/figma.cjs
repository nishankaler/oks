// Studio-authored workflows for the capabilities in OpenCode's Figma pack.
// Keep access explicit. The available MCP methods depend on the connected account.
const workflows = [
  [
    'code-connect',
    'Code Connect',
    'Map design components to their implementations.',
    'Compare component keys, variants and prop types against the real exports. Inspect existing mappings first. Generate minimal mappings following the local framework and validate them with the project tooling. Show the diff before publishing.',
  ],
  [
    'create-new-file',
    'New file',
    'Create a Design, Slides or FigJam file in the intended workspace.',
    'Confirm product, destination and title. Check for duplicates. Inspect the schema for create_new_file and use the chosen team or project. Read back the resulting file and return its URL.',
  ],
  [
    'design-to-code',
    'Design to code',
    'Implement a selected frame with local components.',
    'Extract the file key and node ID from the selection. Request get_design_context and a reference screenshot. Map tokens, responsive constraints and assets to existing components. Render the result, compare at target sizes and list visual discrepancies.',
  ],
  [
    'generate-design',
    'Generate design',
    'Rebuild a screen as editable layers.',
    'Inventory the target screen, typography, components, states and breakpoints. Inspect the target file and available libraries. Build a separate auto-layout frame using existing components and variables. Check text clipping and compare screenshots at each size.',
  ],
  [
    'generate-diagram',
    'Diagram',
    'Turn a process or architecture into a FigJam diagram.',
    'List actors, transitions, branches and failure paths. Choose a supported diagram type from generate_diagram. Validate unique node IDs and edge directions before generation. Return the diagram link and check that each requested flow is represented.',
  ],
  [
    'generate-library',
    'Design system',
    'Build reusable variables and components from a codebase.',
    'Inventory primitive tokens and semantic aliases across themes. Compare variable collections and component keys to avoid duplicates. Stage additions in a separate page. Check bindings, contrast, variant properties and two sample instances before proposing publication.',
  ],
  [
    'generative-plugins',
    'Generative plugins',
    'Create or update a parameterized design generator.',
    'Define bounded parameters, defaults and output dimensions. Inspect create_generative_plugin or update_generative_plugin. Check the current version before updating. Preview default and extreme inputs and verify repeat runs preserve unrelated layers.',
  ],
  [
    'implement-motion',
    'Motion to code',
    'Implement prototype transitions in the project’s animation framework.',
    'Inspect the start and end nodes, triggers, easing, duration and interrupt behavior. Match stable layer identities to code. Implement transitions using the local animation framework with a reduced-motion alternative. Test reversal, cancellation and final layout.',
  ],
  [
    'shaders',
    'Shaders',
    'Create and validate a configurable visual effect.',
    'Inspect the create_shader or update_shader schema and supported language. Define safe ranges for uniforms and normalize coordinates for aspect ratio. Preview on a duplicate layer. Check compilation, alpha edges, contrast and performance at the requested dimensions.',
  ],
  [
    'swiftui',
    'SwiftUI',
    'Translate between SwiftUI views and Figma frames.',
    'Match stacks, alignment, spacing, safe areas and text styles in the source and target. Reuse semantic colors and existing symbols. Compare previews in light and dark appearance, larger Dynamic Type and right-to-left layout.',
  ],
  [
    'use-figjam',
    'FigJam board',
    'Organize ideas into editable sections and connected notes.',
    'Verify the target is FigJam. Read existing bounds and place new sections in free space. Group related notes, label decisions and connect dependencies by node ID. Check overlap and return a link to the new section.',
  ],
  [
    'use-motion',
    'Prototype motion',
    'Animate layers and transitions in a prototype.',
    'Map the timeline to named layers, keyframes, trigger states and easing. Preserve existing interactions on a copy. Preview the initial, intermediate and final states and verify timing, looping and reset behavior.',
  ],
  [
    'use-slides',
    'Slides',
    'Build a presentation with editable text and shapes.',
    'Verify the Slides document, page size and theme. Outline one takeaway per slide. Reuse layouts, keep text editable, and inspect thumbnails for rhythm. Check every slide for overflow and verify order and count before returning the link.',
  ],
  [
    'use',
    'Edit a design',
    'Inspect and modify selected Figma nodes with scoped changes.',
    'Read metadata for the requested nodes and capture a before image. Inspect use_figma and its supported operations. Load fonts before text edits, preserve constraints and component bindings, and limit writes to selected nodes. Compare the resulting screenshot and report changed IDs.',
  ],
]
module.exports = workflows.map(([key, title, summary, task]) => ({
  id: 'oc-figma-' + key,
  name: 'Figma · ' + title,
  source: 'OpenCode · Studio adaptation',
  category: 'Skill',
  requires: 'Select Figma with @ in the same message. Available tools depend on your account.',
  provider: 'Figma',
  summary,
  instructions: [
    'List tools on the selected Figma connection. Inspect the relevant tool schemas before calling them. If the connection, required operation or target is missing, explain what is needed and stop.',
    task,
    'Only make requested changes. Verify the result with a read or preview and distinguish proposals from completed edits.',
  ].join('\n\n'),
}))
