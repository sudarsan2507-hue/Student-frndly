import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Lightformer } from '@react-three/drei';
import { EffectComposer, Bloom } from '@react-three/postprocessing';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import gsap from 'gsap';
import PORTRAITS from '../assets/portraits';
import './VoxelPortrait.css';
import './VoxelPortrait3D.css';

/**
 * VoxelPortrait3D: the WebGL login hero.
 *
 * Every portrait goes through the same beats:
 *   1. ASSEMBLE  cubes fly in (intro: from a scattered shell; later: from the
 *                previous character's cubes) and settle in 3D relief, each
 *                pushed toward the camera by the portrait's depth map.
 *   2. FLATTEN   the relief presses down onto one plane while the camera
 *                settles dead-front at exactly the distance where that plane
 *                covers the same pixels as the <img> cutout.
 *   3. REVEAL    a wave sweeps down the figure; each cube flips over like a
 *                tile and lands as its own slice of the real artwork (an
 *                instanced plane textured with the cutout, per-instance UVs),
 *                with a light flash riding the wave front (bloom). When the
 *                last tile lands the mosaic IS the image, so the swap to the
 *                <img> is pixel-identical and needs no crossfade.
 * Moving to the next character runs REVEAL and FLATTEN backwards, then
 * ASSEMBLE from the current cubes into the next portrait's.
 *
 * Glow: only cubes inside each portrait's `glow` boxes (cigar embers) are
 * pushed above the bloom threshold, plus the reveal's travelling flash.
 *
 * Front-facing at rest, never isometric (see VoxelPortrait.jsx). LoginHero
 * only mounts this with WebGL + motion allowed; the 2D VoxelPortrait covers
 * static / reduced-motion / failure. `onComplete` fires once, when the first
 * portrait has been revealed. Cycling waits while an input has focus.
 */

const MARGIN = 0.98;          // .vp3-real is 98% x 98% object-fit: contain; the camera fit matches it
const DEPTH_UNITS = 18;
const FOV = 30;
const INTRO_S = 2.9;
const MORPH_S = 2.3;
const FLAT_S = 0.7;
const SWEEP_S = 1.05;         // how long the reveal wave takes to travel top to bottom
const FLIP_S = 0.5;           // one tile's flip
const REVEAL_S = SWEEP_S + 0.1 + FLIP_S;
const HOLD_S = 7;
const DRIFT_S = 1.8;          // squad: lineup -> floating bodies
const SPREAD = 1.22;          // how far apart the floating bodies drift (x)
const SPREAD_FIT = 1.32;      // widen the camera fit to keep the spread in frame
const FORM_S = 6;             // squad: seconds per formation
const FORM_MOVE_S = 2.6;      // ...and how long the move between formations takes
const SQUAD_HOLD_S = 19;      // the squad stays up long enough to show all three formations
const holdOf = (p) => (p?.float ? SQUAD_HOLD_S : HOLD_S);
// Bleed portraits (kitty) fill their box edge to edge, top-aligned, with the
// top edge 2% above the box (BLEED_OVER), so the art's own cut-off top edge
// sits off-screen. Must match .vp3-real--bleed in VoxelPortrait3D.css.
const BLEED_OVER = 0.02;
const bleedMQ = typeof window !== 'undefined' ? window.matchMedia('(min-width: 921px)') : null;
const EMBER = new THREE.Color(1.0, 0.42, 0.12).multiplyScalar(3.4);

const easeOutQuart = (p) => 1 - (1 - p) ** 4;
const easeInOutCubic = (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const inBox = (u, v, boxes) => boxes.some(([x0, y0, x1, y1]) => u >= x0 && u <= x1 && v >= y0 && v <= y1);

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
    });
}

function sample(img, cols, rows) {
    const c = document.createElement('canvas');
    c.width = cols; c.height = rows;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, cols, rows);
    return ctx.getImageData(0, 0, cols, rows).data;
}

/** One portrait -> typed arrays for its cubes and tiles, in a fixed cell order. */
async function buildSet(portrait, cols) {
    const [colorImg, depthImg] = await Promise.all([loadImage(portrait.color), loadImage(portrait.depth)]);
    const aspect = colorImg.height / colorImg.width;
    const rows = Math.round(cols * aspect);
    const worldH = cols * aspect;           // world units; 1 unit = one column
    const cellH = worldH / rows;
    const col = sample(colorImg, cols, rows);
    const dep = sample(depthImg, cols, rows);

    const headV = portrait.eyes?.length ? 0.37 : 0.1; // busts: eye line; full figures: the head
    const pos = [], rgb = [], uv = [], radial = [], rdelay = [];
    const tmp = new THREE.Color();
    for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
            const i = (y * cols + x) * 4;
            if (col[i + 3] < 40) continue;
            const r = col[i] / 255, g = col[i + 1] / 255, b = col[i + 2] / 255;
            const u = (x + 0.5) / cols, v = (y + 0.5) / rows;
            const max = Math.max(r, g, b), min = Math.min(r, g, b);
            const sat = max ? (max - min) / max : 0;
            if (sat > 0.25 && inBox(u, v, portrait.glow || [])) tmp.copy(EMBER);
            else {
                tmp.setRGB(r, g, b, THREE.SRGBColorSpace);
                if (sat > 0.3 && max > 0.3 && inBox(u, v, portrait.eyes || [])) tmp.multiplyScalar(3.2);
            }
            pos.push(x - cols / 2 + 0.5, (rows / 2 - y - 0.5) * cellH, (dep[i] / 255 - 0.5) * DEPTH_UNITS);
            rgb.push(tmp.r, tmp.g, tmp.b);
            // texture v runs bottom-up (flipY), rows run top-down
            uv.push(x / cols, 1 - (y + 1) / rows, 1 / cols, 1 / rows);
            radial.push(Math.hypot(u - 0.5, (v - headV) * aspect)); // centre-out from the face
            rdelay.push((v * 0.85 + u * 0.15) * SWEEP_S + Math.random() * 0.1);
        }
    }
    const maxR = Math.max(...radial);

    // Celestial portraits: tag each cube with its body (nearest centre) and
    // record each body's centre and height, so a body can move as one piece.
    let body = null, bodyC = null, bodyH = null;
    if (portrait.bodies?.length) {
        const nb = portrait.bodies.length;
        body = new Uint8Array(radial.length);
        bodyC = new Float32Array(nb * 3);
        bodyH = new Float32Array(nb);
        const cnt = new Float32Array(nb), lo = new Float32Array(nb).fill(Infinity), hi = new Float32Array(nb).fill(-Infinity);
        for (let i = 0; i < radial.length; i++) {
            const u = (pos[i * 3] + cols / 2) / cols;
            let best = 0, bd = Infinity;
            portrait.bodies.forEach((bb, k) => { const d = Math.abs(u - bb.cx); if (d < bd) { bd = d; best = k; } });
            body[i] = best;
            for (let c = 0; c < 3; c++) bodyC[best * 3 + c] += pos[i * 3 + c];
            cnt[best]++;
            lo[best] = Math.min(lo[best], pos[i * 3 + 1]); hi[best] = Math.max(hi[best], pos[i * 3 + 1]);
        }
        for (let k = 0; k < nb; k++) {
            for (let c = 0; c < 3; c++) bodyC[k * 3 + c] /= Math.max(1, cnt[k]);
            bodyH[k] = hi[k] - lo[k];
        }
    }
    return {
        n: radial.length, cols, rows, worldH, cellH,
        bodies: portrait.bodies || null, body, bodyC, bodyH,
        pos: Float32Array.from(pos),
        rgb: Float32Array.from(rgb),
        uv: Float32Array.from(uv),
        radial: Float32Array.from(radial.map((r) => r / maxR)),
        rdelay: Float32Array.from(rdelay),
    };
}

/**
 * Squad formations. Each returns body k's target centre (world units) at
 * time t; bodyPose blends between two of them (S.formA -> S.formB by
 * S.formMix) and then blends the result in from the lineup by f.
 */
const FORMATIONS = [
    // Arc: spread out at staggered depths, each bobbing on its own phase.
    (set, k, t, b, c) => ({
        x: c.x * SPREAD + Math.sin(t * 0.21 + b.phase) * 2.2,
        y: c.y + b.lift + Math.sin(t * 0.55 + b.phase) * 1.8,
        z: c.z + b.depth + Math.sin(t * 0.33 + b.phase * 1.3) * 3,
    }),
    // Orbit: all four circle a shared centre, like moons.
    (set, k, t, b, c) => {
        const n = set.bodies.length, a = t * 0.17 + (k * Math.PI * 2) / n, r = set.cols * 0.31;
        return { x: Math.sin(a) * r, y: c.y + Math.sin(t * 0.5 + b.phase) * 1.4, z: Math.cos(a) * r * 0.45 - 4 };
    },
    // Tiers: alternate high/back and low/front, a constellation.
    (set, k, t, b, c) => ({
        x: c.x * 0.96,
        y: c.y + (k % 2 ? -7 : 7) + Math.sin(t * 0.6 + b.phase) * 1.4,
        z: c.z + (k % 2 ? 12 : -12) + Math.sin(t * 0.3 + b.phase) * 2,
    }),
];
const easeIO = (p) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);

/** Where a floating body is at time t, blended in by f (0 = lineup, 1 = afloat). */
function bodyPose(set, k, t, f, out, S) {
    const b = set.bodies[k];
    const c = { x: set.bodyC[k * 3], y: set.bodyC[k * 3 + 1], z: set.bodyC[k * 3 + 2] };
    out.cx = c.x; out.cy = c.y; out.cz = c.z;
    const A = FORMATIONS[S.formA](set, k, t, b, c), B = FORMATIONS[S.formB](set, k, t, b, c);
    const m = easeIO(S.formMix);
    out.dx = f * (A.x + (B.x - A.x) * m - c.x);
    out.dy = f * (A.y + (B.y - A.y) * m - c.y);
    out.dz = f * (A.z + (B.z - A.z) * m - c.z);
    out.yaw = f * Math.sin(t * 0.24 + b.phase) * 0.22;
    out.roll = f * Math.sin(t * 0.17 + b.phase * 0.7) * 0.035;
    return out;
}

function shuffled(n) {
    const a = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; }
    return a;
}

function allocPlan(N, kind) {
    return {
        kind, N,
        from: new Float32Array(N * 3), to: new Float32Array(N * 3),
        c0: new Float32Array(N * 3), c1: new Float32Array(N * 3),
        bulge: new Float32Array(N * 3), rot: new Float32Array(N * 2),
        delay: new Float32Array(N), dur: new Float32Array(N),
    };
}

function introPlan(set) {
    const p = allocPlan(set.n, 'intro');
    for (let i = 0; i < set.n; i++) {
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(THREE.MathUtils.lerp(-0.2, 1, Math.random()));
        const dist = 30 + Math.random() * 70;
        for (let k = 0; k < 3; k++) { p.to[i * 3 + k] = set.pos[i * 3 + k]; p.c0[i * 3 + k] = p.c1[i * 3 + k] = set.rgb[i * 3 + k]; }
        p.from[i * 3] = set.pos[i * 3] + Math.sin(phi) * Math.cos(theta) * dist;
        p.from[i * 3 + 1] = set.pos[i * 3 + 1] + Math.sin(phi) * Math.sin(theta) * dist;
        p.from[i * 3 + 2] = set.pos[i * 3 + 2] + Math.cos(phi) * dist;
        p.delay[i] = set.radial[i] * 1.25 + Math.random() * 0.3;
        p.dur[i] = 0.85 + Math.random() * 0.5;
        p.rot[i * 2] = (Math.random() - 0.5) * Math.PI * 3;
        p.rot[i * 2 + 1] = (Math.random() - 0.5) * Math.PI * 3;
    }
    return p;
}

function morphPlan(A, B) {
    const N = Math.max(A.n, B.n);
    const p = allocPlan(N, 'morph');
    const ia = shuffled(A.n), ib = shuffled(B.n);
    for (let i = 0; i < N; i++) {
        const a = i < A.n ? ia[i] : ia[(Math.random() * A.n) | 0];
        const b = i < B.n ? ib[i] : ib[(Math.random() * B.n) | 0];
        for (let k = 0; k < 3; k++) {
            p.from[i * 3 + k] = A.pos[a * 3 + k]; p.to[i * 3 + k] = B.pos[b * 3 + k];
            p.c0[i * 3 + k] = A.rgb[a * 3 + k]; p.c1[i * 3 + k] = B.rgb[b * 3 + k];
        }
        // Burst mostly toward the camera, a little sideways, then settle.
        p.bulge[i * 3] = (Math.random() - 0.5) * 40;
        p.bulge[i * 3 + 1] = (Math.random() - 0.5) * 30;
        p.bulge[i * 3 + 2] = 20 + Math.random() * 45;
        p.delay[i] = B.radial[b] * 0.55 + Math.random() * 0.2;
        p.dur[i] = 1.2 + Math.random() * 0.35;
        p.rot[i * 2] = (Math.random() - 0.5) * Math.PI * 2;
        p.rot[i * 2 + 1] = (Math.random() - 0.5) * Math.PI * 2;
    }
    return p;
}

/** Instanced plane material that samples one cell of the cutout per instance. */
function makeTileMaterial() {
    const m = new THREE.MeshBasicMaterial({ transparent: true, alphaTest: 0.02, toneMapped: false });
    m.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nattribute vec4 aUvRect;')
            .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_MAP\n\tvMapUv = aUvRect.xy + uv * aUvRect.zw;\n#endif');
    };
    return m;
}

function Voxels({ S, capacity, textures }) {
    const cubeRef = useRef();
    const tileRef = useRef();
    const dummy = useMemo(() => new THREE.Object3D(), []);
    const cubeGeo = useMemo(() => new RoundedBoxGeometry(0.88, 0.88, 0.88, 1, 0.12), []);
    const tileGeo = useMemo(() => {
        const g = new THREE.PlaneGeometry(1, 1);
        g.setAttribute('aUvRect', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
        return g;
    }, [capacity]);
    const tileMat = useMemo(makeTileMaterial, []);
    const bound = useRef(null); // which set the tile UVs are currently written for
    const poses = useMemo(() => [], []);

    useEffect(() => {
        cubeRef.current.setColorAt(0, new THREE.Color());
        tileRef.current.setColorAt(0, new THREE.Color());
        cubeRef.current.count = 0;
        tileRef.current.count = 0;
        return () => { cubeGeo.dispose(); tileGeo.dispose(); tileMat.dispose(); };
    }, [cubeGeo, tileGeo, tileMat]);

    useFrame(() => {
        const cubes = cubeRef.current, tiles = tileRef.current;
        if (!cubes || !tiles) return;
        const cc = cubes.instanceColor.array, tc = tiles.instanceColor.array;

        if (S.mode === 'plan' && S.plan) {
            const plan = S.plan, t = S.t, morph = plan.kind === 'morph';
            cubes.count = plan.N; tiles.count = 0;
            for (let i = 0; i < plan.N; i++) {
                const p = clamp01((t - plan.delay[i]) / plan.dur[i]);
                const i3 = i * 3;
                const e = morph ? easeInOutCubic(p) : easeOutQuart(p);
                const arc = morph ? Math.sin(Math.PI * p) : 0;
                const k = 1 - e;
                dummy.position.set(
                    plan.from[i3] * k + plan.to[i3] * e + plan.bulge[i3] * arc,
                    plan.from[i3 + 1] * k + plan.to[i3 + 1] * e + plan.bulge[i3 + 1] * arc,
                    plan.from[i3 + 2] * k + plan.to[i3 + 2] * e + plan.bulge[i3 + 2] * arc,
                );
                const spin = morph ? arc : k;
                dummy.rotation.set(plan.rot[i * 2] * spin, plan.rot[i * 2 + 1] * spin, 0);
                dummy.scale.setScalar(morph ? 1 - 0.35 * arc : (p <= 0 ? 0 : 0.25 + 0.75 * e));
                dummy.updateMatrix();
                cubes.setMatrixAt(i, dummy.matrix);
                const cm = morph ? clamp01((p - 0.3) / 0.4) : 1; // colour swaps mid-air
                for (let c = 0; c < 3; c++) cc[i3 + c] = plan.c0[i3 + c] + (plan.c1[i3 + c] - plan.c0[i3 + c]) * cm;
            }
        } else if (S.mode === 'rest' && S.set && S.set.bodies && S.float > 0) {
            // Floating bodies. Each girl turns and drifts about her own centre;
            // once afloat her cubes flatten (fflat) and flip into tiles of the
            // real artwork (freveal), so she floats as her actual picture.
            const set = S.set, f = S.float, t = S.time, rv = S.freveal, ff = S.fflat;
            if (bound.current !== set) {
                tiles.geometry.attributes.aUvRect.array.set(set.uv);
                tiles.geometry.attributes.aUvRect.needsUpdate = true;
                tileMat.map = textures[S.idx];
                tileMat.needsUpdate = true;
                bound.current = set;
            }
            const nb = set.bodies.length;
            for (let k = 0; k < nb; k++) bodyPose(set, k, t, f, poses[k] || (poses[k] = {}), S);
            cubes.count = set.n; tiles.count = set.n;
            for (let i = 0; i < set.n; i++) {
                const i3 = i * 3, P = poses[set.body[i]];
                const lx = set.pos[i3] - P.cx, ly = set.pos[i3 + 1] - P.cy, lz = (set.pos[i3 + 2] - P.cz) * (1 - ff);
                const cy = Math.cos(P.yaw), sy = Math.sin(P.yaw), cr = Math.cos(P.roll), sr = Math.sin(P.roll);
                const rx = lx * cy + lz * sy, rz = -lx * sy + lz * cy;
                const wx = P.cx + rx * cr - ly * sr + P.dx, wy = P.cy + rx * sr + ly * cr + P.dy, wz = P.cz + rz + P.dz;
                const r = clamp01((rv - set.rdelay[i]) / FLIP_S);
                dummy.position.set(wx, wy, wz);
                dummy.rotation.set(0, P.yaw + (r < 0.5 ? (r / 0.5) * Math.PI / 2 : 0), P.roll);
                dummy.scale.setScalar(r < 0.5 ? 1 : 0);
                dummy.updateMatrix();
                cubes.setMatrixAt(i, dummy.matrix);
                // Cubes in space: lift brightness (not colour) so dark outfits
                // read as slate instead of vanishing; embers (> 1) untouched.
                const r0 = set.rgb[i3], g0 = set.rgb[i3 + 1], b0 = set.rgb[i3 + 2];
                if (r0 > 1 || g0 > 1 || b0 > 1) { cc[i3] = r0; cc[i3 + 1] = g0; cc[i3 + 2] = b0; }
                else {
                    const L = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0;
                    const target = Math.min(0.95, Math.sqrt(L) * 0.95 + 0.04);
                    const m = 1 + (Math.min(4, target / Math.max(L, 0.02)) - 1) * 0.6 * f;
                    const fl = 0.045 * f;
                    cc[i3] = Math.min(1.2, r0 * m + fl); cc[i3 + 1] = Math.min(1.2, g0 * m + fl); cc[i3 + 2] = Math.min(1.2, b0 * m + fl * 1.6);
                }
                const q = r < 0.5 ? 0 : (r - 0.5) / 0.5;
                dummy.rotation.set(0, P.yaw - (1 - easeOutQuart(q)) * Math.PI / 2, P.roll);
                dummy.scale.set(r < 0.5 ? 0 : 1, r < 0.5 ? 0 : set.cellH, 1);
                dummy.updateMatrix();
                tiles.setMatrixAt(i, dummy.matrix);
                tc[i3] = tc[i3 + 1] = tc[i3 + 2] = 1 + 1.15 * Math.sin(Math.PI * q);
            }
            tiles.instanceMatrix.needsUpdate = true;
            tiles.instanceColor.needsUpdate = true;
            S.poses = poses;
        } else if (S.mode === 'rest' && S.set) {
            const set = S.set, flat = S.flat, rev = S.reveal;
            if (bound.current !== set) {
                tiles.geometry.attributes.aUvRect.array.set(set.uv);
                tiles.geometry.attributes.aUvRect.needsUpdate = true;
                tileMat.map = textures[S.idx];
                tileMat.needsUpdate = true;
                bound.current = set;
            }
            cubes.count = set.n; tiles.count = set.n;
            for (let i = 0; i < set.n; i++) {
                const i3 = i * 3;
                const x = set.pos[i3], y = set.pos[i3 + 1], z = set.pos[i3 + 2] * (1 - flat);
                const r = clamp01((rev - set.rdelay[i]) / FLIP_S);
                // cube: first half of the flip, turning edge-on
                dummy.position.set(x, y, z);
                dummy.rotation.set(0, r < 0.5 ? (r / 0.5) * Math.PI / 2 : 0, 0);
                dummy.scale.setScalar(r < 0.5 ? 1 : 0);
                dummy.updateMatrix();
                cubes.setMatrixAt(i, dummy.matrix);
                cc[i3] = set.rgb[i3]; cc[i3 + 1] = set.rgb[i3 + 1]; cc[i3 + 2] = set.rgb[i3 + 2];
                // tile: second half, turning face-on, flashing as it lands
                const q = r < 0.5 ? 0 : (r - 0.5) / 0.5;
                dummy.position.set(x, y, 0);
                dummy.rotation.set(0, -(1 - easeOutQuart(q)) * Math.PI / 2, 0);
                dummy.scale.set(r < 0.5 ? 0 : 1, r < 0.5 ? 0 : set.cellH, 1);
                dummy.updateMatrix();
                tiles.setMatrixAt(i, dummy.matrix);
                const flash = 1 + 1.15 * Math.sin(Math.PI * q);
                tc[i3] = tc[i3 + 1] = tc[i3 + 2] = flash;
            }
            tiles.instanceMatrix.needsUpdate = true;
            tiles.instanceColor.needsUpdate = true;
        }
        cubes.instanceMatrix.needsUpdate = true;
        cubes.instanceColor.needsUpdate = true;
    });

    return (
        <>
            <instancedMesh ref={cubeRef} args={[cubeGeo, undefined, capacity]} frustumCulled={false}>
                <meshStandardMaterial roughness={0.42} metalness={0.08} envMapIntensity={0.4} />
            </instancedMesh>
            <instancedMesh ref={tileRef} args={[tileGeo, tileMat, capacity]} frustumCulled={false} />
        </>
    );
}

/** Camera: fits the frame like the <img>, swings out during flights, dead-front when flat. */
function Rig({ S, pointer }) {
    const { camera, size } = useThree();
    const look = useMemo(() => new THREE.Vector3(0, 0, 0), []);
    const smooth = useRef({ x: 0, y: 0 });

    useFrame((_, dt) => {
        const half = THREE.MathUtils.degToRad(FOV / 2);
        const aspect = size.width / Math.max(1, size.height);
        const fitH = (S.worldH / 2) / Math.tan(half);
        const fitW = (S.worldW / 2) / (Math.tan(half) * aspect);
        const relief = (DEPTH_UNITS / 2) * (1 - S.flat);
        // Contain (default) vs cover-from-the-top (bleed, desktop only).
        const tan = Math.tan(half);
        const dBleed = Math.min(fitW, S.worldH / ((2 + 4 * BLEED_OVER) * tan));
        const bl = bleedMQ?.matches ? S.bleed : 0;
        const base = (Math.max(fitH, fitW) / MARGIN) * (1 - bl) + dBleed * bl + relief;
        const bleedY = bl * (S.worldH / 2 - (1 + 2 * BLEED_OVER) * tan * dBleed);

        S.time += dt;
        const damp = 1 - Math.exp(-dt * 4);
        smooth.current.x += (pointer.current.x - smooth.current.x) * damp;
        smooth.current.y += (pointer.current.y - smooth.current.y) * damp;
        const par = 1 - S.flat; // no parallax once flat, so the plane lines up with the <img>

        const a = S.cam;
        // Afloat: a slow, small orbit and gentler cursor parallax, so pointing at
        // the card can't swing the squad out of its column.
        const drift = S.float * Math.sin(S.time * 0.11) * 0.07;
        const yaw = -0.55 * a * S.side + smooth.current.x * (0.12 - 0.06 * S.float) * par + drift;
        const pitch = 0.2 * a - smooth.current.y * (0.07 - 0.03 * S.float) * par + S.float * Math.sin(S.time * 0.07) * 0.04;
        const dist = base * (1 + 0.4 * a);
        // Phones: the docked card covers the bottom of the stage, and a wide
        // floating squad is short; aim lower so the bodies ride higher.
        const lift = aspect < 0.9 ? -S.float * S.worldH * 0.2 : 0;
        look.set(0, lift + bleedY, 0);
        camera.position.set(
            Math.sin(yaw) * Math.cos(pitch) * dist,
            Math.sin(pitch) * dist + lift + bleedY,
            Math.cos(yaw) * Math.cos(pitch) * dist,
        );
        camera.lookAt(look);
    });
    return null;
}

function haloTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)');
    grad.addColorStop(0.35, 'rgba(255,255,255,0.35)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
}

/**
 * Celestial layer for floating portraits: a twinkling starfield, a halo and a
 * tilted orbit ring per body in its own hue, and faint constellation lines
 * linking the bodies' heads. Everything fades with S.cosmos.
 */
function Cosmos({ S, sets }) {
    const set = sets.find((x) => x?.bodies);
    const nb = set?.bodies.length || 0;
    const stars = useMemo(() => {
        const mk = (n, seed) => {
            const a = new Float32Array(n * 3);
            let r = seed;
            const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
            for (let i = 0; i < n; i++) {
                a[i * 3] = (rnd() - 0.5) * 900;
                a[i * 3 + 1] = (rnd() - 0.5) * 560;
                a[i * 3 + 2] = -60 - rnd() * 420;
            }
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.BufferAttribute(a, 3));
            return g;
        };
        return [mk(900, 7), mk(500, 91)];
    }, []);
    const halo = useMemo(haloTexture, []);
    const starMats = useRef([]);
    const halos = useRef([]);
    const rings = useRef([]);
    const lineRef = useRef();
    const group = useRef();
    const linePos = useMemo(() => new Float32Array(Math.max(2, nb) * 3), [nb]);

    useEffect(() => () => { stars.forEach((g) => g.dispose()); halo.dispose(); }, [stars, halo]);

    useFrame(() => {
        const c = S.cosmos, t = S.time;
        if (group.current) group.current.visible = c > 0.001;
        if (c <= 0.001 || !set) return;
        starMats.current.forEach((m, i) => { if (m) m.opacity = c * (0.55 + 0.35 * Math.sin(t * (1.3 + i * 0.7) + i * 2)); });
        if (group.current) group.current.rotation.z = t * 0.004;
        const P = S.poses;
        for (let k = 0; k < nb; k++) {
            const p = P?.[k];
            if (!p) continue;
            const x = p.cx + p.dx, y = p.cy + p.dy, z = p.cz + p.dz, h = set.bodyH[k];
            const hs = halos.current[k];
            if (hs) {
                hs.position.set(x, y + h * 0.05, z - 14);
                hs.scale.set(h * 0.55, h * 0.75, 1);
                hs.material.opacity = c * (0.26 + 0.06 * Math.sin(t * 0.9 + k));
            }
            const rg = rings.current[k];
            if (rg) {
                rg.position.set(x, y - h * 0.04, z);
                rg.rotation.set(1.22 + 0.08 * Math.sin(t * 0.3 + k), p.yaw, 0.18 * (k % 2 ? 1 : -1) + t * 0.05);
                rg.material.opacity = c * 0.4;
            }
            linePos[k * 3] = x; linePos[k * 3 + 1] = y + h * 0.42; linePos[k * 3 + 2] = z;
        }
        if (lineRef.current) {
            lineRef.current.geometry.attributes.position.needsUpdate = true;
            lineRef.current.material.opacity = c * 0.14;
        }
    });

    if (!set) return null;
    return (
        <group ref={group} visible={false}>
            {stars.map((g, i) => (
                <points key={i} geometry={g}>
                    <pointsMaterial ref={(m) => { starMats.current[i] = m; }} size={i ? 2.4 : 1.5} sizeAttenuation transparent depthWrite={false}
                        color={i ? '#e9e4ff' : '#ffffff'} opacity={0} toneMapped={false} />
                </points>
            ))}
            {set.bodies.map((b, k) => (
                <sprite key={`h${k}`} ref={(o) => { halos.current[k] = o; }}>
                    <spriteMaterial map={halo} color={b.hue} transparent opacity={0} depthWrite={false} blending={THREE.AdditiveBlending} />
                </sprite>
            ))}
            {set.bodies.map((b, k) => (
                <mesh key={`r${k}`} ref={(o) => { rings.current[k] = o; }}>
                    <ringGeometry args={[set.bodyH[k] * 0.21, set.bodyH[k] * 0.21 + 0.3, 120]} />
                    <meshBasicMaterial color={b.hue} transparent opacity={0} side={THREE.DoubleSide} depthWrite={false} toneMapped={false} />
                </mesh>
            ))}
            <line ref={lineRef}>
                <bufferGeometry>
                    <bufferAttribute attach="attributes-position" array={linePos} count={nb} itemSize={3} />
                </bufferGeometry>
                <lineBasicMaterial color="#cfc6ff" transparent opacity={0} depthWrite={false} />
            </line>
        </group>
    );
}

function Effects({ S }) {
    const bloomRef = useRef();
    useFrame(() => {
        if (bloomRef.current) bloomRef.current.intensity = S.bloom;
    });
    return (
        <EffectComposer multisampling={2}>
            {/* No depth-of-field: it halved the frame rate on integrated GPUs
                (57 -> 32 fps on an Intel HD 520 mid-morph) for a subtle effect. */}
            {/* Threshold sits above the brightest lit white (~1.1): only embers and
                the reveal flash bloom. No vignette (it outlines the transparent canvas). */}
            <Bloom ref={bloomRef} luminanceThreshold={1.3} luminanceSmoothing={0.1} mipmapBlur radius={0.42} intensity={0} />
        </EffectComposer>
    );
}

function readAccent() {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    try { return new THREE.Color(v || '#5A51BE'); } catch { return new THREE.Color('#5A51BE'); }
}

const typing = () => {
    const el = document.activeElement;
    return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
};

export default function VoxelPortrait3D({ className = '', onComplete }) {
    const [ready, setReady] = useState(false);
    const [shown, setShown] = useState(-1);      // which <img> is showing; -1 = the canvas is
    const [running, setRunning] = useState(true);
    const sets = useRef([]);
    const S = useRef({ mode: 'plan', plan: null, set: null, idx: 0, t: 0, flat: 0, reveal: 0, cam: 1, side: 1, bloom: 0, worldW: 100, worldH: 100, float: 0, cosmos: 0, time: 0, poses: null, fflat: 0, freveal: 0, bleed: PORTRAITS[0].bleed ? 1 : 0, formA: 0, formB: 0, formMix: 0 }).current;
    const [space, setSpace] = useState(false); // deep-space window behind floating portraits
    const [active, setActive] = useState(0);     // character the pills highlight
    const [busy, setBusy] = useState(true);      // mid-transition: pills locked
    const [cycle, setCycle] = useState(0);       // restarts the pill progress bar
    const ctl = useRef(null);                    // { goTo(i), next() } once the timeline is live
    const tiltRef = useRef(null);
    const pointer = useRef({ x: 0, y: 0 });
    const doneRef = useRef(onComplete);
    doneRef.current = onComplete;
    const accent = useMemo(readAccent, []);
    const narrow = useMemo(() => window.innerWidth < 700, []);
    const colsOf = (p) => (p.cols ? p.cols[narrow ? 1 : 0] : (narrow ? 60 : 96));
    // Instance buffers sized once, for the largest grid among the portraits.
    const capacity = useMemo(
        () => Math.max(...PORTRAITS.map((p) => colsOf(p) * Math.round(colsOf(p) * (p.aspect || 1.5)))),
        [narrow], // eslint-disable-line react-hooks/exhaustive-deps
    );
    const textures = useMemo(() => {
        const loader = new THREE.TextureLoader();
        return PORTRAITS.map((p) => {
            const t = loader.load(p.color);
            t.colorSpace = THREE.SRGBColorSpace;
            t.anisotropy = 4;
            return t;
        });
    }, []);
    useEffect(() => () => textures.forEach((t) => t.dispose()), [textures]);

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                sets.current[0] = await buildSet(PORTRAITS[0], colsOf(PORTRAITS[0]));
                if (!alive) return;
                S.plan = introPlan(sets.current[0]);
                S.worldH = sets.current[0].worldH;
                S.worldW = sets.current[0].cols;
                setReady(true);
                for (let i = 1; i < PORTRAITS.length; i++) {
                    sets.current[i] = await buildSet(PORTRAITS[i], colsOf(PORTRAITS[i]));
                    if (!alive) return;
                }
            } catch {
                if (alive) { setShown(0); setRunning(false); doneRef.current?.(); }
            }
        })();
        return () => { alive = false; };
    }, [narrow, S]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (!ready) return undefined;
        let current = 0;
        let tl = null;
        let killed = false;
        let busyNow = true;
        const after = (s, fn) => gsap.delayedCall(s, () => !killed && fn());

        // FLATTEN + REVEAL for the set currently at rest, then hand over to its <img>.
        const reveal = (tline, at, idx, first) => {
            tline.add(() => { S.mode = 'rest'; S.set = sets.current[idx]; S.idx = idx; S.reveal = 0; }, at)
                .to(S, { flat: 1, duration: FLAT_S, ease: 'power2.inOut' }, at + 0.05)
                .to(S, { bloom: 0.85, duration: 0.4 }, at + FLAT_S * 0.6)
                .to(S, { reveal: REVEAL_S, duration: REVEAL_S, ease: 'none' }, at + FLAT_S * 0.6)
                .add(() => {
                    setShown(idx);           // pixel-identical swap; no crossfade needed
                    if (first) doneRef.current?.();
                    after(0.1, () => setRunning(false));
                    busyNow = false; setBusy(false); setCycle((c) => c + 1);
                    scheduleNext();
                }, at + FLAT_S * 0.6 + REVEAL_S + 0.05);
        };

        // DRIFT: a floating set never flattens into an <img>; it spreads out in
        // space and stays live (the canvas keeps rendering while it's shown).
        const drift = (tline, at, idx) => {
            const B = sets.current[idx];
            tline.add(() => {
                S.mode = 'rest'; S.set = B; S.idx = idx; S.reveal = 0; S.flat = 0; S.float = 0;
                S.fflat = 0; S.freveal = 0; S.formA = 0; S.formB = 0; S.formMix = 0; setSpace(true);
            }, at)
                .to(S, { float: 1, cosmos: 1, worldW: B.cols * SPREAD_FIT, duration: DRIFT_S, ease: 'power2.inOut' }, at)
                .to(S, { bloom: 0.9, duration: 0.8 }, at)
                .to(S, { fflat: 1, duration: FLAT_S, ease: 'power2.inOut' }, at + DRIFT_S * 0.75)
                .to(S, { freveal: REVEAL_S, duration: REVEAL_S, ease: 'none' }, at + DRIFT_S * 0.75 + FLAT_S * 0.6)
                .add(() => { busyNow = false; setBusy(false); setCycle((c) => c + 1); startFormations(); scheduleNext(); },
                    at + DRIFT_S * 0.75 + FLAT_S * 0.6 + REVEAL_S);
        };

        // Squad: step through the formations while it's up.
        let formTl = null;
        const startFormations = () => {
            formTl?.kill();
            formTl = gsap.timeline({ repeat: -1, delay: FORM_S - FORM_MOVE_S });
            formTl.add(() => { S.formA = S.formB; S.formB = (S.formB + 1) % FORMATIONS.length; S.formMix = 0; })
                .to(S, { formMix: 1, duration: FORM_MOVE_S, ease: 'none' })
                .to({}, { duration: FORM_S - FORM_MOVE_S });
        };

        const scheduleNext = () => {
            tl = gsap.timeline({ delay: holdOf(PORTRAITS[current]) });
            tl.add(() => {
                const next = (current + 1) % PORTRAITS.length;
                if (typing() || !sets.current[next]) { tl.kill(); scheduleNext(); return; }
                morphTo(next);
            });
        };

        const morphTo = (next) => {
            const A = sets.current[current], B = sets.current[next];
            busyNow = true; setBusy(true); setActive(next);
            if (A.bodies) {
                // Leaving the floating squad: bodies settle back into the lineup,
                // the cosmos fades, then the cubes morph into the next portrait.
                formTl?.kill();
                const U = REVEAL_S * 0.8; // tiles flip back to cubes first
                tl = gsap.timeline();
                tl.to(S, { freveal: 0, duration: U, ease: 'none' }, 0)
                  .to(S, { fflat: 0, duration: FLAT_S, ease: 'power2.inOut' }, U * 0.6)
                  .add(() => setSpace(false), U)
                  .to(S, { float: 0, cosmos: 0, formMix: 0, worldW: A.cols, duration: 1.1, ease: 'power2.inOut' }, U)
                  .add(() => { S.formA = 0; S.formB = 0; S.plan = morphPlan(A, B); S.mode = 'plan'; S.t = 0; S.side = -S.side; }, U + 1.15)
                  .to(S, { t: MORPH_S, duration: MORPH_S, ease: 'none' }, U + 1.15)
                  .to(S, { cam: 0.4, duration: MORPH_S * 0.5, ease: 'sine.inOut', yoyo: true, repeat: 1 }, U + 1.15)
                  .to(S, { worldH: B.worldH, worldW: B.cols, bleed: PORTRAITS[next].bleed ? 1 : 0, duration: MORPH_S, ease: 'power2.inOut' }, U + 1.15);
                current = next;
                if (B.bodies) drift(tl, U + 1.2 + MORPH_S, next); else reveal(tl, U + 1.2 + MORPH_S, next, false);
                return;
            }
            // Back to the flat, fully-revealed mosaic of A (identical to its <img>).
            S.mode = 'rest'; S.set = A; S.idx = current; S.flat = 1; S.reveal = REVEAL_S; S.cam = 0; S.t = 0;
            setRunning(true);
            after(0.08, () => setShown(-1)); // let the canvas draw A once before the img goes
            tl = gsap.timeline({ delay: 0.15 });
            tl.to(S, { bloom: 0.85, duration: 0.3 }, 0)
              .to(S, { reveal: 0, duration: REVEAL_S * 0.8, ease: 'none' }, 0)          // tiles flip back to cubes
              .to(S, { flat: 0, duration: FLAT_S, ease: 'power2.inOut' }, REVEAL_S * 0.55) // relief returns
              .add(() => { S.plan = morphPlan(A, B); S.mode = 'plan'; S.t = 0; S.side = -S.side; }, REVEAL_S * 0.8 + 0.25)
              .to(S, { t: MORPH_S, duration: MORPH_S, ease: 'none' }, REVEAL_S * 0.8 + 0.25)
              .to(S, { cam: 0.4, duration: MORPH_S * 0.5, ease: 'sine.inOut', yoyo: true, repeat: 1 }, REVEAL_S * 0.8 + 0.25)
              .to(S, { bloom: 0.8, duration: 0.4 }, REVEAL_S * 0.8 + 0.3)
              .to(S, { worldH: B.worldH, worldW: B.cols, bleed: PORTRAITS[next].bleed ? 1 : 0, duration: MORPH_S, ease: 'power2.inOut' }, REVEAL_S * 0.8 + 0.25); // re-fit for B's size
            current = next;
            if (B.bodies) drift(tl, REVEAL_S * 0.8 + 0.25 + MORPH_S + 0.05, next);
            else reveal(tl, REVEAL_S * 0.8 + 0.25 + MORPH_S + 0.05, next, false);
        };

        // Pills / click: jump straight to a character instead of waiting out the hold.
        ctl.current = {
            goTo: (i) => {
                if (killed || busyNow || i === current || !sets.current[i]) return;
                tl?.kill();
                morphTo(i);
            },
            next: () => ctl.current?.goTo((current + 1) % PORTRAITS.length),
        };

        tl = gsap.timeline();
        tl.to(S, { t: INTRO_S, duration: INTRO_S, ease: 'none' }, 0)
          .to(S, { cam: 0, duration: INTRO_S + 0.2, ease: 'power3.inOut' }, 0)
          .to(S, { bloom: 0.9, duration: 0.8, ease: 'power2.out' }, INTRO_S - 0.9);
        reveal(tl, INTRO_S + 0.15, 0, true);

        return () => { killed = true; ctl.current = null; tl?.kill(); formTl?.kill(); gsap.killTweensOf(S); };
    }, [ready, S]);

    // Idle: once a cutout is showing, the stage tilts a few degrees toward the
    // cursor (fine pointers only). Applied to a wrapper around BOTH the canvas
    // and the cutouts, so the pixel-identical handover still lines up.
    const idle = shown >= 0;
    useEffect(() => {
        const el = tiltRef.current;
        const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
        if (!el || !fine) return undefined;
        let raf = 0;
        const cur = { x: 0, y: 0 };
        const read = (name) => parseFloat(el.style.getPropertyValue(name)) || 0;
        cur.x = read('--ry') / 5; cur.y = -read('--rx') / 3.5;
        const tick = () => {
            const tx = idle ? pointer.current.x : 0, ty = idle ? pointer.current.y : 0;
            cur.x += (tx - cur.x) * 0.06; cur.y += (ty - cur.y) * 0.06;
            el.style.setProperty('--ry', `${(cur.x * 5).toFixed(3)}deg`);
            el.style.setProperty('--rx', `${(-cur.y * 3.5).toFixed(3)}deg`);
            const settled = !idle && Math.abs(cur.x) < 0.002 && Math.abs(cur.y) < 0.002;
            if (!settled) raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [idle]);

    useEffect(() => {
        const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
        if (!fine) return undefined;
        const onMove = (e) => {
            pointer.current.x = (e.clientX / window.innerWidth - 0.5) * 2;
            pointer.current.y = (e.clientY / window.innerHeight - 0.5) * 2;
        };
        window.addEventListener('pointermove', onMove, { passive: true });
        return () => window.removeEventListener('pointermove', onMove);
    }, []);

    return (
        <div className={`voxel-portrait ${className}`}>
            <div className="voxel-stage">
                <div className="voxel-content">
                  <div
                    ref={tiltRef}
                    className={`vp3-tilt ${idle ? 'is-idle' : ''}`}
                    onClick={() => ctl.current?.next()}
                    title={idle ? 'Next character' : undefined}
                  >
                   <div className={`vp3-breathe ${idle ? 'is-idle' : ''}`}>
                    <div className={`vp3-space ${space ? 'is-on' : ''}`} aria-hidden="true" />
                    {PORTRAITS.map((p, i) => (
                        <img
                            key={p.id}
                            src={p.color}
                            alt={i === shown ? p.alt : ''}
                            aria-hidden={i === shown ? undefined : 'true'}
                            className={`vp3-real ${p.bleed ? 'vp3-real--bleed' : ''} ${i === shown ? 'is-in' : ''}`}
                            draggable="false"
                        />
                    ))}
                    {ready && (
                        <div className={`vp3-gl ${shown >= 0 ? 'is-out' : ''}`} aria-hidden="true">
                            <Canvas
                                flat
                                frameloop={running ? 'always' : 'never'}
                                dpr={[1, 1.5]}
                                camera={{ fov: FOV, near: 1, far: 3000, position: [0, 0, 600] }}
                                gl={{ alpha: true, antialias: false, powerPreference: 'high-performance' }}
                            >
                                <ambientLight intensity={1.0} />
                                <directionalLight position={[-30, 40, 90]} intensity={1.45} />
                                <directionalLight position={[40, 10, -60]} intensity={5} color={accent} />
                                <Environment resolution={128} frames={1}>
                                    <Lightformer form="rect" intensity={2} position={[0, 4, 6]} scale={[10, 3, 1]} />
                                    <Lightformer form="rect" intensity={1.2} color={accent} position={[6, 0, -4]} scale={[3, 8, 1]} />
                                </Environment>
                                <Cosmos S={S} sets={sets.current} />
                                <Voxels S={S} capacity={capacity} textures={textures} />
                                <Rig S={S} pointer={pointer} />
                                <Effects S={S} />
                            </Canvas>
                        </div>
                    )}
                   </div>
                  </div>
                </div>
                {ready && (
                    <div className="vp3-pills" role="group" aria-label="Characters">
                        {PORTRAITS.map((p, i) => (
                            <button
                                key={p.id}
                                type="button"
                                className={`vp3-pill ${i === active ? 'is-active' : ''}`}
                                aria-label={`Show ${p.id}`}
                                aria-pressed={i === active}
                                disabled={busy && i !== active}
                                onClick={() => ctl.current?.goTo(i)}
                            >
                                {i === active && !busy && (
                                    <span key={cycle} className="vp3-pill-fill" style={{ animationDuration: `${holdOf(p)}s` }} />
                                )}
                            </button>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
