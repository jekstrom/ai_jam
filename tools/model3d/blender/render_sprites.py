"""Render a GLB model into sprite frames with headless Blender.

Usage:
  blender -b --factory-startup --python render_sprites.py -- <config.json>

The config is written by model3d.render (tools/model3d/blender.ts). The script prints one
line starting with MODEL3D_RESULT followed by a JSON summary, which the tool reads.
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector


def load_config():
    argv = sys.argv
    if "--" not in argv:
        raise SystemExit("expected -- <config.json>")
    path = argv[argv.index("--") + 1]
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mesh_objects():
    return [o for o in bpy.context.scene.objects if o.type in {"MESH", "CURVE", "SURFACE", "META", "FONT"}]


def world_bounds(objs):
    lo = Vector((math.inf, math.inf, math.inf))
    hi = Vector((-math.inf, -math.inf, -math.inf))
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in objs:
        ev = obj.evaluated_get(depsgraph)
        for corner in ev.bound_box:
            p = ev.matrix_world @ Vector(corner)
            lo = Vector((min(lo.x, p.x), min(lo.y, p.y), min(lo.z, p.z)))
            hi = Vector((max(hi.x, p.x), max(hi.y, p.y), max(hi.z, p.z)))
    return lo, hi


def setup_render(cfg):
    scene = bpy.context.scene
    scene.render.resolution_x = cfg["width"]
    scene.render.resolution_y = cfg["height"]
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = bool(cfg["transparent"])
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA" if cfg["transparent"] else "RGB"
    scene.render.image_settings.color_depth = "8"
    try:
        scene.view_settings.view_transform = "Standard"
    except TypeError:
        pass

    flat = bool(cfg["flatShading"])
    if flat:
        scene.render.engine = "BLENDER_WORKBENCH"
        shading = scene.display.shading
        shading.light = "FLAT" if cfg["lighting"] == "flat" else "STUDIO"
        shading.color_type = "TEXTURE"
        shading.show_specular_highlight = False
        shading.show_shadows = False
        shading.show_cavity = False
        scene.display.render_aa = "8"
        for obj in mesh_objects():
            if obj.type == "MESH":
                for poly in obj.data.polygons:
                    poly.use_smooth = False
    else:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
        if hasattr(scene, "eevee"):
            scene.eevee.taa_render_samples = 32

    world = bpy.data.worlds.new("model3d_world")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg is not None:
        strength = {"studio": 0.6, "flat": 1.0, "rim": 0.25}[cfg["lighting"]]
        bg.inputs[0].default_value = (1.0, 1.0, 1.0, 1.0)
        bg.inputs[1].default_value = strength


def add_sun(name, direction, energy):
    light = bpy.data.lights.new(name, type="SUN")
    light.energy = energy
    light.angle = math.radians(15)
    obj = bpy.data.objects.new(name, light)
    bpy.context.scene.collection.objects.link(obj)
    obj.rotation_euler = Vector(direction).to_track_quat("-Z", "Y").to_euler()
    return obj


def setup_lights(cfg, center, radius):
    if cfg["flatShading"]:
        return
    lighting = cfg["lighting"]
    if lighting == "studio":
        add_sun("key", (-0.6, 0.8, -1.0), 3.0)
        add_sun("fill", (0.9, 0.5, -0.4), 1.2)
    elif lighting == "flat":
        add_sun("front", (0.0, 1.0, -0.3), 1.0)
    else:  # rim
        add_sun("key", (-0.5, 0.9, -0.8), 2.0)
        add_sun("rim", (0.3, -1.0, -0.6), 4.0)


def make_camera(cfg, center, radius):
    cam_data = bpy.data.cameras.new("model3d_camera")
    cam = bpy.data.objects.new("model3d_camera", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    aspect = cfg["width"] / cfg["height"]
    margin = cfg["margin"]
    span = radius * 2.0 * margin
    if cfg["camera"] == "orthographic":
        cam_data.type = "ORTHO"
        cam_data.ortho_scale = span * max(1.0, aspect)
        distance = radius * 4.0 + 1.0
    else:
        cam_data.type = "PERSP"
        cam_data.lens = cfg["focalLength"]
        half_fov = math.atan(cam_data.sensor_width / (2.0 * cam_data.lens))
        if aspect < 1.0:
            half_fov = math.atan(math.tan(half_fov) * aspect)
        distance = (radius * margin) / max(math.sin(half_fov), 1e-3)
    cam_data.clip_start = max(distance / 1000.0, 0.001)
    cam_data.clip_end = distance + radius * 10.0 + 10.0
    return cam, distance


def place_camera(cam, center, distance, azimuth_deg, elevation_deg):
    az = math.radians(azimuth_deg)
    el = math.radians(elevation_deg)
    offset = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
    cam.location = center + offset * distance
    direction = center - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def render_to(path):
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def main():
    cfg = load_config()
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=cfg["input"])
    objs = mesh_objects()
    if not objs:
        print("MODEL3D_ERROR " + json.dumps({"error": "no mesh objects in model"}))
        raise SystemExit(3)

    scene = bpy.context.scene
    actions = list(bpy.data.actions)
    frames = []
    os.makedirs(cfg["outputDir"], exist_ok=True)

    setup_render(cfg)
    lo, hi = world_bounds(objs)
    center = (lo + hi) / 2.0
    radius = max((hi - lo).length / 2.0, 1e-4)
    setup_lights(cfg, center, radius)
    cam, distance = make_camera(cfg, center, radius)

    if cfg["mode"] in ("turntable", "both"):
        count = cfg["angles"]
        for i in range(count):
            azimuth = cfg["startAngle"] + 360.0 * i / count
            place_camera(cam, center, distance, azimuth, cfg["elevation"])
            name = "frame_%02d.png" % i
            render_to(os.path.join(cfg["outputDir"], name))
            frames.append({"file": name, "kind": "turntable", "index": i, "azimuthDegrees": round(azimuth % 360.0, 4)})

    animation_info = None
    if cfg["mode"] in ("animation", "both"):
        if not actions:
            print("MODEL3D_ERROR " + json.dumps({"error": "model has no animations"}))
            raise SystemExit(4)
        wanted = cfg.get("animationName")
        action = None
        if wanted:
            action = bpy.data.actions.get(wanted)
            if action is None:
                names = [a.name for a in actions]
                print("MODEL3D_ERROR " + json.dumps({"error": "animation not found", "available": names}))
                raise SystemExit(5)
        else:
            action = actions[0]
        start, end = action.frame_range
        count = cfg["animationFrames"]
        place_camera(cam, center, distance, cfg["animationAngle"], cfg["elevation"])
        for i in range(count):
            t = i / count if count > 1 else 0.0
            frame = start + (end - start) * t
            scene.frame_set(int(math.floor(frame)), subframe=frame - math.floor(frame))
            name = "anim_%02d.png" % i
            render_to(os.path.join(cfg["outputDir"], name))
            frames.append({"file": name, "kind": "animation", "index": i, "frame": round(frame, 4)})
        animation_info = {"name": action.name, "start": start, "end": end, "available": [a.name for a in actions]}

    summary = {
        "blenderVersion": bpy.app.version_string,
        "engine": scene.render.engine,
        "frames": frames,
        "animation": animation_info,
        "bounds": {"min": list(lo), "max": list(hi)},
    }
    print("MODEL3D_RESULT " + json.dumps(summary))


main()
