/**
 * Login-hero portraits, in the order the 3D hero cycles through them.
 * The first one is the main character and also what the 2D/static fallback
 * shows (its 64-wide grid is ../login-portrait-voxel.png, box-filtered from
 * kitty-color.webp).
 *
 * `kitty` is the user's own reference art (Reference/kawaii-cat-girl-*.png,
 * crop box (770, 0, 4245, 2880)), cut out with isnet-anime, line-art kept
 * opaque, earlier purple colourisation kept, 1200x995 with the crop edges
 * feathered over 36px. Portraits may differ in aspect ratio; the hero
 * re-fits the camera per portrait.
 *
 * The other four were generated with Qwen-Image (Apache-2.0; outputs usable
 * commercially) via the public `mcp-tools/Qwen-Image` Hugging Face Space,
 * with one shared style prompt (full-body adult woman, crisp black line-art,
 * clean cel shading, plain light-grey background) so they read as a set.
 * Then, offline (scripts not checked in):
 *   - background removed with rembg's `isnet-anime` segmentation model
 *   - each figure scaled to the same height (98.5%) and centred in an
 *     800x1200 frame, so they are whole (no crop edges) and equally sized
 *   - depth map from Depth Anything V2 Small, 200x300, bright = near
 *   - `glow`: boxes in normalised [x0, y0, x1, y1] coords around the lit end
 *     of each cigar; saturated cells inside become ember-coloured
 *   - `eyes` (kitty): boxes whose saturated cells keep their colour but are
 *     boosted 3.2x
 * Glow/eye cells are the only ones pushed above the bloom threshold.
 */
import kittyColor from './kitty-color.webp';
import kittyDepth from './kitty-depth.png';
import squadColor from './squad-color.webp';
import squadDepth from './squad-depth.png';

/*
 * `cols` = voxel grid columns [desktop, narrow screens]. Wide pictures need
 * more columns, or slim figures dissolve into a few blocks. `aspect` is
 * height / width of the image, used to size the instance buffers up front.
 *
 * `squad` is the four gun-girl cutouts (violet, copper, teal, silver; files
 * kept alongside as <id>-color.webp / <id>-depth.png) composed side by side
 * at equal height with 10% overlap, inner two painted on top, into one
 * 1696x1200 lineup, with its own Depth Anything map. Its `glow` boxes are
 * each girl's cigar box translated into lineup coordinates. To show a girl
 * on her own again, add an entry for her with cols ~[96, 60].
 */
const PORTRAITS = [
    {
        id: 'kitty',
        bleed: true, // desktop: fill from the top so her cut-off ear tips sit above the screen edge
        color: kittyColor,
        depth: kittyDepth,
        cols: [96, 60],
        aspect: 995 / 1200,
        glow: [],
        eyes: [[0.30, 0.30, 0.433, 0.433], [0.617, 0.30, 0.733, 0.433]],
        alt: 'Illustrated cat-eared girl with dark violet hair and bright blue eyes, making a peace sign',
    },
    {
        id: 'squad',
        color: squadColor,
        depth: squadDepth,
        cols: [140, 96],
        aspect: 1200 / 1696,
        glow: [[0.073, 0.083, 0.1032, 0.136], [0.4131, 0.083, 0.4452, 0.136], [0.5423, 0.083, 0.5721, 0.136], [0.9584, 0.104, 0.9881, 0.162]],
        // Celestial scene: instead of resolving into the flat lineup, the squad
        // floats apart in 3D space. cx = each girl's centre in the lineup (0..1);
        // hue tints her halo and orbit ring; depth/lift place her in the arc;
        // phase de-syncs her drift from the others.
        float: true,
        bodies: [
            { id: 'violet', cx: 0.1335, hue: '#9d82ff', depth: -10, lift: 3, phase: 0.0 },
            { id: 'copper', cx: 0.367, hue: '#ec9a62', depth: 8, lift: -4, phase: 1.7 },
            { id: 'teal', cx: 0.6126, hue: '#4fd0bf', depth: -4, lift: 4, phase: 3.1 },
            { id: 'silver', cx: 0.8461, hue: '#d6dbea', depth: 10, lift: -3, phase: 4.6 },
        ],
        alt: 'Four illustrated women side by side with guns and cigars: violet hair in a leather trench coat, a copper-haired gunslinger, black and teal hair in a bomber jacket, and a silver bob in a pinstripe suit',
    },
];

export default PORTRAITS;
