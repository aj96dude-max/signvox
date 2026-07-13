"""
convert_model.py
================
Manually converts asl_cnn_model.h5 → TF.js LayersModel JSON + binary weights.
Uses ONLY h5py and numpy — no tensorflowjs package, no SavedModel, no CLI.
Automatically cleans Keras 3 metadata (`DTypePolicy`, `module`, `build_input_shape`)
to ensure 100% compatibility with TF.js Keras 2 deserializer (`tf.loadLayersModel`).
"""

import os, json, struct, io
import numpy as np
import h5py

MODEL_H5 = os.path.join(os.path.dirname(__file__), 'asl_cnn_model.h5')
OUT_DIR  = os.path.join(os.path.dirname(__file__), '..', 'tfjs_model')
os.makedirs(OUT_DIR, exist_ok=True)

SHARD_NAME = 'group1-shard1of1.bin'

def h5_attr(obj, key, default=None):
    v = obj.attrs.get(key, default)
    if isinstance(v, bytes): return v.decode()
    return v

# ── Read model architecture from H5 ──────────────────────────────
print("[1/4] Reading .h5 file...")
with h5py.File(MODEL_H5, 'r') as f:
    model_config_raw = h5_attr(f, 'model_config')
    if model_config_raw is None:
        model_config_raw = h5_attr(f.get('model_weights', f), 'model_config')
    model_cfg = json.loads(model_config_raw)

print("  Architecture loaded.")
print(f"  Class name: {model_cfg.get('class_name', 'Sequential')}")

# ── Clean Keras 3 topology for TF.js Keras 2 deserializer ────────
def clean_keras3_for_tfjs(obj):
    if isinstance(obj, dict):
        # Handle DTypePolicy dict directly
        if obj.get('class_name') == 'DTypePolicy':
            return obj.get('config', {}).get('name', 'float32')
        
        # Clean initializers / layers by stripping Keras 3 module tags
        out = {}
        for k, v in obj.items():
            if k in ('module', 'registered_name', 'build_input_shape'):
                continue
            if k == 'dtype' and isinstance(v, dict):
                out[k] = v.get('config', {}).get('name', 'float32')
                continue
            if k == 'batch_shape':
                out['batch_input_shape'] = v
                out['batch_shape'] = v
            else:
                out[k] = clean_keras3_for_tfjs(v)
        return out
    elif isinstance(obj, list):
        return [clean_keras3_for_tfjs(x) for x in obj]
    else:
        return obj

cleaned_cfg = clean_keras3_for_tfjs(model_cfg)

# ── Extract all layer weights in order ────────────────────────────
print("\n[2/4] Extracting weights...")

def get_weights_from_h5(h5file):
    weights = []
    wnames_attr = h5file.attrs.get('layer_names')
    if wnames_attr is None:
        wnames_attr = h5file['model_weights'].attrs.get('layer_names')
        weight_root = h5file['model_weights']
    else:
        weight_root = h5file

    model_name = h5file.attrs.get('model_config')
    if model_name:
        try:
            model_name = json.loads(model_name if not isinstance(model_name, bytes) else model_name.decode()).get('config', {}).get('name', 'sequential_1')
        except:
            model_name = 'sequential_1'
    else:
        model_name = 'sequential_1'

    for layer_name_b in wnames_attr:
        layer_name = layer_name_b.decode() if isinstance(layer_name_b, bytes) else layer_name_b
        layer_group = weight_root[layer_name]
        weight_names_attr = layer_group.attrs.get('weight_names', [])
        for wname_b in weight_names_attr:
            wname = wname_b.decode() if isinstance(wname_b, bytes) else wname_b
            parts = wname.split('/')
            if len(parts) > 2 and parts[0] == model_name:
                clean_wname = '/'.join(parts[1:])
            elif len(parts) == 3:
                clean_wname = '/'.join(parts[1:])
            else:
                clean_wname = wname
            data = layer_group[wname][()]
            weights.append((clean_wname, data.astype(np.float32)))
    return weights

with h5py.File(MODEL_H5, 'r') as f:
    all_weights = get_weights_from_h5(f)

for name, arr in all_weights:
    print(f"  {name:60s} shape={arr.shape} dtype={arr.dtype}")

# ── Pack all weights into a single .bin shard ─────────────────────
print(f"\n[3/4] Packing {len(all_weights)} weight tensors into binary shard...")
buf = io.BytesIO()
manifest_entries = []
offset = 0

for wname, arr in all_weights:
    flat = arr.flatten(order='C').astype('<f4')
    raw  = flat.tobytes()
    buf.write(raw)
    nbytes = len(raw)
    manifest_entries.append({
        'name': wname,
        'shape': list(arr.shape),
        'dtype': 'float32',
    })
    offset += nbytes
    print(f"  {wname:60s}  {nbytes:8d} bytes")

bin_data = buf.getvalue()
total_bytes = len(bin_data)
print(f"\n  Total binary size: {total_bytes / 1024:.1f} KB")

bin_path = os.path.join(OUT_DIR, SHARD_NAME)
with open(bin_path, 'wb') as f:
    f.write(bin_data)
print(f"  Written: {bin_path}")

# ── Build model.json ──────────────────────────────────────────────
print("\n[3b/4] Building model.json...")

weights_manifest = [{
    'paths': [SHARD_NAME],
    'weights': manifest_entries
}]

model_json = {
    'format': 'layers-model',
    'generatedBy': 'convert_model.py',
    'convertedBy': 'manual-h5py',
    'modelTopology': {
        'model_config': cleaned_cfg,
        'keras_version': '2.11.0',
        'backend': 'tensorflow'
    },
    'weightsManifest': weights_manifest,
    'userDefinedMetadata': {
        'signature': {
            'inputs': {'input_1': {'name': 'input_1', 'dtype': 'DT_FLOAT', 'tensorShape': {'dim': [{'size': '-1'}, {'size': '64'}, {'size': '64'}, {'size': '3'}]}}},
            'outputs': {},
        }
    }
}

model_json_path = os.path.join(OUT_DIR, 'model.json')
with open(model_json_path, 'w') as f:
    json.dump(model_json, f, indent=2)
print(f"  Written: {model_json_path}")

# ── Write signvox_meta.json ───────────────────────────────────────
print("\n[4/4] Writing signvox_meta.json...")

LABELS_27 = [
    "A","B","C","D","E","F","G","H","I","J","K","L","M",
    "N","O","P","Q","R","S","T","U","V","W","X","Y","Z","nothing"
]
LABELS_29 = [
    "A","B","C","D","E","F","G","H","I","J","K","L","M",
    "N","O","P","Q","R","S","T","U","V","W","X","Y","Z",
    "space","del","nothing"
]
num_classes = 27
if 'config' in cleaned_cfg and 'layers' in cleaned_cfg['config']:
    num_classes = cleaned_cfg['config']['layers'][-1]['config'].get('units', 27)
labels = LABELS_27 if num_classes == 27 else LABELS_29

last_conv = None
if 'config' in cleaned_cfg and 'layers' in cleaned_cfg['config']:
    for layer_cfg in reversed(cleaned_cfg['config']['layers']):
        if 'conv' in layer_cfg.get('class_name', '').lower():
            last_conv = layer_cfg['config']['name']
            break

meta = {
    "modelPath":    "./tfjs_model/model.json",
    "inputShape":   [None, 64, 64, 3],
    "outputShape":  [None, num_classes],
    "lastConvLayer": last_conv,
    "labels":       labels,
    "numClasses":   num_classes,
    "frameSize":    64,
    "notes": "Input: 64x64x3 RGB normalized to [0,1]. Output: softmax. Grad-CAM target: lastConvLayer."
}
meta_path = os.path.join(OUT_DIR, 'signvox_meta.json')
with open(meta_path, 'w') as f:
    json.dump(meta, f, indent=2)
print(f"  Written: {meta_path}")

# ── Summary ───────────────────────────────────────────────────────
print("\n" + "=" * 60)
print("[SUCCESS] CONVERSION COMPLETE")
print("=" * 60)
for fn in sorted(os.listdir(OUT_DIR)):
    sz = os.path.getsize(os.path.join(OUT_DIR, fn)) / 1024
    print(f"  {fn:42s}  {sz:8.1f} KB")
print(f"\nIn browser, load with:")
print(f"   tf.loadLayersModel('./tfjs_model/model.json')")
print(f"   Labels ({num_classes}): {labels}")
print(f"   Grad-CAM layer: {last_conv}")
