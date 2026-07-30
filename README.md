# Pan Forge

Turns a static sim-racing screenshot into a panning shot — car sharp, world
sweeping past it.

Runs entirely in the browser. Nothing to install, no model downloads, no upload
— the image never leaves the machine it's opened on.

## Using it

1. Drop in a screenshot.
2. **Box** tool: drag an ellipse round the car for a rough mask.
3. **Brush**: tidy the edges. Hold <kbd>Alt</kbd> to erase, `[` / `]` to resize.
4. **Wheels**: click each wheel, drag to size it.
5. Set the sweep, then export a full-size PNG.

Shift-drag on the image moves the sweep centre — put it roughly where the
camera was aimed.

## Two-shot mode (better, and worth the extra 20 seconds)

In a replay, park the camera and don't touch it. Take one screenshot with the
car in frame, and a second once it has passed. Load the first normally, then
**Load empty-track shot**.

Differencing the two frames gives a near-perfect mask *and* a genuine empty
background to blur. That removes the two things that make faked pans look
faked: a hand-painted edge, and the car's own pixels smearing outward into a
halo. Both shots must be the same resolution from the same camera position.

## Why it looks like a pan and not a blur filter

- **The sweep is an arc, not a straight line.** A real pan rotates the camera
  about a vertical axis, so the background travels in concentric arcs. Straight
  motion blur is the single most common giveaway. (Straight mode is there if
  you want it.)
- **Foreground streaks harder than background.** Near kerbing and grass sweep
  much further across the frame than a distant treeline. The Foreground bias
  slider drives that gradient.
- **The car region is inpainted before blurring.** Otherwise the blur kernel
  drags car-coloured pixels outward and leaves a ghost hugging the bodywork.
- **The wheels spin.** A sim screenshot freezes them perfectly, which reads as
  a render instantly. Rotational blur on the wheels does more for realism than
  everything else combined.
- **The car isn't perfectly sharp.** A touch of softness sells handheld
  tracking.

## Files

| File | Role |
|---|---|
| `index.html` | UI — masking tools, sliders, preview, export |
| `engine.js` | Render pipeline: clean plate → sweep → depth ramp → car → wheels |

Preview renders at up to 1500px wide for responsiveness; export always renders
at the source resolution.
