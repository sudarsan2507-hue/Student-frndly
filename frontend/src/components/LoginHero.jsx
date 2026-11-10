import React, { Suspense, lazy, useEffect, useMemo, useRef } from 'react';
import VoxelPortrait from './VoxelPortrait';

// three.js + postprocessing + GSAP are ~200 KB gz, so they load in their own
// chunk and only when the 3D path is actually going to run.
const VoxelPortrait3D = lazy(() => import('./VoxelPortrait3D'));

// WebGL that is actually hardware-accelerated. Machines with no usable GPU
// still expose WebGL, but through a software rasteriser (SwiftShader,
// llvmpipe, Microsoft Basic Render Driver); there the 3D intro runs at a few
// frames a second and starves the main thread, so use the 2D hero instead.
function hasWebGL() {
    try {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2') || c.getContext('webgl');
        if (!gl) return false;
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return !/swiftshader|llvmpipe|softpipe|basic render driver|software/i.test(renderer);
    } catch {
        return false;
    }
}

/** If the 3D scene throws (lost context, driver issue), drop to the 2D hero. */
class Fallback3D extends React.Component {
    constructor(props) { super(props); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(err) { console.warn('3D login hero failed, using 2D fallback:', err?.message); }
    render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/**
 * Picks the login hero: the 3D voxel build when WebGL exists and motion is
 * allowed (MotionContext + prefers-reduced-motion), otherwise the Canvas2D
 * VoxelPortrait, which already handles the static/reduced-motion case.
 */
// The auth cards wait for the hero's first reveal. On machines with no GPU,
// browsers still report WebGL but render it in software, and the intro can
// crawl for a minute; never hold the card back longer than this.
const MAX_WAIT_MS = 8000;

export default function LoginHero({ animate = true, onComplete }) {
    const use3D = useMemo(() => {
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        return animate && !reduced && hasWebGL();
    }, [animate]);

    // Fire onComplete once: from the hero, or from the safety timeout.
    const fired = useRef(false);
    const cbRef = useRef(onComplete);
    cbRef.current = onComplete;
    const once = useMemo(() => () => {
        if (fired.current) return;
        fired.current = true;
        cbRef.current?.();
    }, []);
    useEffect(() => {
        const t = setTimeout(once, MAX_WAIT_MS);
        return () => clearTimeout(t);
    }, [once]);

    const flat = <VoxelPortrait animate={animate} onComplete={once} />;
    if (!use3D) return flat;

    return (
        <Fallback3D fallback={flat}>
            <Suspense fallback={null}>
                <VoxelPortrait3D onComplete={once} />
            </Suspense>
        </Fallback3D>
    );
}
