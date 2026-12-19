#!/usr/bin/env python3
"""
Shader bench: times the terrain bake shaders on the GPU, without a browser.

    sh tools/shader-bench/run.sh [--ref HEAD] [--level 4] [--patches 64] [--reps 10]

1. Capture (Node): capture.ts runs the real World-tab patch creation
   (TerrainPatchOperation.createPatch) on a real tectonic world and records
   every bake draw: shader, uniforms, textures, target.
2. Replay (here): the draws run on the GPU through a headless OpenGL context
   (EGL, moderngl), with the same shader source three.js compiles.  Each draw
   is timed with GPU timer queries.

Reported, in ms per patch (median over the repetitions):
  passes   - each bake pass as the app runs it, and the whole bake
  modules  - single shader functions (modules/*.glsl), run with the uniforms
             of the real elevation pass; their main() replaces the pass's main()

--ref REF captures the same thing from a commit (read with `git archive`) and
shows both side by side.  Texture uploads and CPU work are not timed.
"""

import argparse
import base64
import json
import re
import statistics
import subprocess
import sys
import tarfile
import io
from pathlib import Path

import moderngl
import numpy as np

HERE  = Path(__file__).resolve().parent
REPO  = HERE.parent.parent
CACHE = HERE / '.cache'

# What three.js adds in front of a GLSL3 ShaderMaterial (WebGLProgram.js),
# minus the built-in uniforms and attributes the bake shaders do not use.
PRECISION = """precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
precision highp isampler2D;
precision highp usampler2D;
"""
VERTEX_EXTRA = "in vec3 position;\n"
FRAGMENT_EXTRA = "#define varying in\n#define texture2D texture\n"


# ── Capture ──────────────────────────────────────────────────────────────────

def source_tree(ref):
    """The repo itself, or the commit `ref` extracted into the cache (read-only git)."""
    if ref is None:
        return REPO, 'working tree'
    sha = subprocess.run(['git', 'rev-parse', '--short', ref], cwd=REPO,
                         check=True, capture_output=True, text=True).stdout.strip()
    root = CACHE / f'tree-{sha}'
    if not root.exists():
        archive = subprocess.run(['git', 'archive', sha, 'src/client'], cwd=REPO,
                                 check=True, capture_output=True).stdout
        tarfile.open(fileobj=io.BytesIO(archive)).extractall(root, filter='data')
    return root, f'{ref} ({sha})'


def capture(root, args, tag):
    out = CACHE / tag
    out.mkdir(parents=True, exist_ok=True)
    subprocess.run(['npx', 'webpack', '--config', str(HERE / 'webpack.capture.js'),
                    '--env', f'root={root}', '--env', f'out={out}'],
                   cwd=REPO, check=True, capture_output=True, text=True)
    run = subprocess.run(['node', str(out / 'capture.cjs'), '--out', str(out / 'capture.json'),
                          '--level', str(args.level), '--patches', str(args.patches),
                          '--degree', str(args.degree), '--seed', str(args.seed)],
                         cwd=REPO, capture_output=True, text=True)
    if run.returncode != 0:
        sys.exit(f'capture failed for {tag}:\n{run.stderr[-3000:]}')
    return json.loads((out / 'capture.json').read_text())


# ── Replay ───────────────────────────────────────────────────────────────────

def shader_source(version_free_source, defines, extra):
    lines = ['#version 300 es', PRECISION.strip()]
    lines += [f'#define {k} {v}' for k, v in defines.items()]
    return '\n'.join(lines) + '\n' + extra + version_free_source


def replace_main(source, main):
    """`source` with its last `void main() {...}` replaced by `main`."""
    start = [m.start() for m in re.finditer(r'void\s+main\s*\(\s*\)\s*\{', source)][-1]
    depth, i = 0, source.index('{', start)
    while True:
        depth += {'{': 1, '}': -1}.get(source[i], 0)
        i += 1
        if depth == 0:
            return source[:start] + main + source[i:]


class Replay:
    """GPU resources of one capture, and the timed replay of its draws."""

    def __init__(self, ctx, cap):
        self.ctx = ctx
        self.cap = cap
        self.quad = ctx.buffer(np.array([-1, -1, 0, 1, -1, 0, -1, 1, 0,
                                         -1, 1, 0, 1, -1, 0, 1, 1, 0], 'f4'))
        self.textures = {k: self._data_texture(t) for k, t in cap['textures'].items()}
        self.targets = {k: self._target(t) for k, t in cap['targets'].items()}
        self.programs = {}
        for key, p in cap['programs'].items():
            self.programs[key] = self.compile(p, p['fragment'])

    def _data_texture(self, t):
        data = base64.b64decode(t['data'])
        tex = self.ctx.texture((t['width'], t['height']), t['components'], data, dtype='f4')
        f = moderngl.LINEAR if t['filter'] == 'linear' else moderngl.NEAREST
        tex.filter = (f, f)
        tex.repeat_x = tex.repeat_y = False
        return tex

    def _target(self, t):
        texs = [self.ctx.texture((t['width'], t['height']), 4, dtype=t['dtype']) for _ in range(t['count'])]
        for tex in texs:
            tex.filter = (moderngl.LINEAR, moderngl.LINEAR)
            tex.repeat_x = tex.repeat_y = False
        return {'textures': texs, 'fbo': self.ctx.framebuffer(color_attachments=texs),
                'size': (t['width'], t['height'])}

    def compile(self, program, fragment):
        prog = self.ctx.program(
            vertex_shader=shader_source(program['vertex'], program['defines'], VERTEX_EXTRA),
            fragment_shader=shader_source(fragment, program['defines'], FRAGMENT_EXTRA),
        )
        return {'prog': prog, 'vao': self.ctx.vertex_array(prog, [(self.quad, '3f', 'position')])}

    def bind(self, compiled, uniforms):
        """Sets the captured uniform values; returns the textures to bind (unit, texture)."""
        prog = compiled['prog']
        units = []
        for name, u in uniforms.items():
            if name not in prog:
                continue   # optimised out by the compiler
            member = prog[name]
            if u['t'] in ('data', 'target'):
                tex = self.textures[u['id']] if u['t'] == 'data' \
                    else self.targets[u['target']]['textures'][u['index']]
                units.append((len(units), tex))
                member.value = len(units) - 1
            elif u['t'] == 'num':
                member.value = int(u['v']) if member.fmt.endswith(('i', 'I')) else float(u['v'])
            elif u['t'] in ('arr', 'vec'):
                member.value = tuple(u['v']) if u['t'] == 'vec' else list(u['v'])
        return units

    def draw(self, compiled, draw, query=None):
        units = self.bind(compiled, draw['uniforms'])
        for unit, tex in units:
            tex.use(location=unit)
        target = self.targets[draw['target']]
        fbo = target['fbo']
        fbo.use()
        fbo.viewport = (0, 0, *target['size'])
        fbo.scissor = tuple(draw['scissor']) if draw['scissor'] else None
        fbo.clear(0.0, 0.0, 0.0, 1.0)
        if query is None:
            compiled['vao'].render(moderngl.TRIANGLES)
        else:
            with query:
                compiled['vao'].render(moderngl.TRIANGLES)

    def time_draws(self, items, reps, warmup=2):
        """items: [(group, compiled, draw)].  Median over reps of the GPU ms per group."""
        per_rep = []
        for rep in range(warmup + reps):
            queries = [(group, self.ctx.query(time=True)) for group, _, _ in items]
            for (group, compiled, draw), (_, q) in zip(items, queries):
                self.draw(compiled, draw, q)
            self.ctx.finish()
            totals = {}
            for group, q in queries:
                totals[group] = totals.get(group, 0.0) + q.elapsed / 1e6
            if rep >= warmup:
                per_rep.append(totals)
        return {g: statistics.median(r[g] for r in per_rep) for g in per_rep[0]}

    def bench_passes(self, reps):
        cap = self.cap
        items = [(cap['programs'][d['program']]['name'], self.programs[d['program']], d) for d in cap['draws']]
        n = len(cap['patches'])
        ms = {g: v / n for g, v in self.time_draws(items, reps).items()}
        ms['total'] = sum(ms.values())
        return ms

    def bench_modules(self, modules, reps):
        cap = self.cap
        results, errors = {}, {}
        for name, (base, main) in modules.items():
            key = next((k for k, p in cap['programs'].items() if p['name'] == base), None)
            if key is None:
                errors[name] = f'no "{base}" pass'
                continue
            program = cap['programs'][key]
            try:
                compiled = self.compile(program, replace_main(program['fragment'], main))
            except moderngl.Error as e:
                errors[name] = str(e).strip().splitlines()[-1][:120]
                continue
            items = [(name, compiled, d) for d in cap['draws'] if d['program'] == key]
            results[name] = self.time_draws(items, reps)[name] / len(cap['patches'])
        return results, errors


def load_modules():
    """modules/*.glsl: a `// base: <pass>` line, then a main() run in that pass."""
    modules = {}
    for f in sorted((HERE / 'modules').glob('*.glsl')):
        text = f.read_text()
        base = re.search(r'^//\s*base:\s*(\w+)', text, re.M).group(1)
        modules[f.stem] = (base, text)
    return modules


# ── Report ───────────────────────────────────────────────────────────────────

def report(columns, info):
    print(info)
    labels = [c['label'] for c in columns]
    head = f"{'ms / patch (GPU)':<26}" + ''.join(f'{l:>22}' for l in labels)
    if len(columns) == 2:
        head += f"{'speed-up':>10}"

    for section in ('passes', 'modules'):
        print(f'\n{head}' if section == 'passes' else '')
        print(section)
        names = []
        for c in columns:
            names += [n for n in list(c[section]) + list(c.get(section + '_errors', {})) if n not in names]
        for n in names:
            cells = [c[section].get(n) for c in columns]
            row = f'  {n:<24}'
            for c, v in zip(columns, cells):
                row += f'{v:>22.3f}' if v is not None else f"{'n/a':>22}"
            if len(cells) == 2 and None not in cells and cells[0] > 0:
                row += f'{cells[1] / cells[0]:>9.2f}x'
            print(row)
        for c in columns:
            for n, e in c.get(section + '_errors', {}).items():
                print(f'  ! {c["label"]}, {n}: {e}')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--ref', help='also bench this commit, side by side (e.g. HEAD)')
    ap.add_argument('--level', type=int, default=4, help='quadtree level of the patches (default 4)')
    ap.add_argument('--patches', type=int, default=64, help='patches, spread over the globe (default 64)')
    ap.add_argument('--degree', type=int, default=2, help='icosahedron subdivision of the tile world (default 2)')
    ap.add_argument('--seed', type=int, default=1, help='seed of the tectonic world (default 1)')
    ap.add_argument('--reps', type=int, default=10, help='timed repetitions (default 10)')
    ap.add_argument('--device', type=int, default=0, help='EGL device index (GPU)')
    ap.add_argument('--json', help='also write the results to this file')
    args = ap.parse_args()

    ctx = moderngl.create_context(standalone=True, backend='egl', device_index=args.device, require=430)
    modules = load_modules()

    columns = []
    for ref in ([None, args.ref] if args.ref else [None]):
        root, label = source_tree(ref)
        tag = 'current' if ref is None else root.name
        print(f'capturing {label} ...', file=sys.stderr)
        cap = capture(root, args, tag)
        replay = Replay(ctx, cap)
        print(f'replaying {label} ...', file=sys.stderr)
        passes = replay.bench_passes(args.reps)
        mods, errors = replay.bench_modules(modules, args.reps)
        columns.append({'label': label, 'passes': passes, 'modules': mods, 'modules_errors': errors,
                        'biome_edges': [p['biomeEdges'] for p in cap['patches']]})

    edges = columns[0]['biome_edges']
    info = (f"GPU: {ctx.info['GL_RENDERER']}\n"
            f"{len(edges)} patches at level {args.level}, world degree {args.degree} seed {args.seed}, "
            f"biome edges per patch {min(edges)}-{max(edges)}, median of {args.reps} runs")
    report(columns, info)
    if args.json:
        Path(args.json).write_text(json.dumps({'info': info, 'columns': columns}, indent=2))


if __name__ == '__main__':
    main()
