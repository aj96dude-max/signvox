"""
generate_synthetic_50words.py
=============================
Generates a realistic 50-Word Synthetic ASL/Sign Language Dataset based on
21-point MediaPipe 3D Hand Landmarks (63 coordinates per frame).

Outputs:
  1. tfjs_model/synthetic_50words.json -> Canonical dictionary of 50 words,
     their anatomical descriptions, joint profiles, and 3D centroid vectors.
  2. Synthesizes 10,000 training samples with anatomical variance to train
     a high-accuracy lightweight TF.js multi-class dense neural network
     (tfjs_model/mediapipe_words/model.json) for instant browser classification.
"""

import os, json, math, random, io
import numpy as np
import tensorflow as tf

OUT_DIR = os.path.join(os.path.dirname(__file__), '..', 'tfjs_model')
os.makedirs(OUT_DIR, exist_ok=True)
MP_MODEL_DIR = os.path.join(OUT_DIR, 'mediapipe_words')
os.makedirs(MP_MODEL_DIR, exist_ok=True)

# ── 1. Vocabulary Definitions (50 Words) ──────────────────────────
WORDS_50 = [
    ("Hello", "Open palm waving right to left", [1, 1, 1, 1, 1]),
    ("Thank You", "Flat hand moving forward from chin", [1, 1, 1, 1, 1]),
    ("Please", "Flat hand circling gently on chest", [1, 1, 1, 1, 1]),
    ("Yes", "Closed fist nodding up and down from wrist", [0, 0, 0, 0, 0]),
    ("No", "Index, middle, and thumb snapping together", [1, 1, 1, 0, 0]),
    ("Help", "Closed fist resting on flat upward palm", [0, 0, 0, 0, 0]),
    ("More", "Fingertips of both hands tapped together in bunched O", [0.5, 0.5, 0.5, 0.5, 0.5]),
    ("Eat / Food", "Pinch hand tapping repeatedly near mouth", [0.5, 0.5, 0.5, 0.5, 0.5]),
    ("Water", "W hand shape (index, middle, ring extended) tapped near chin", [0, 1, 1, 1, 0]),
    ("Stop", "Flat right hand chopping down vertically onto left palm", [1, 1, 1, 1, 1]),
    ("Good", "Flat hand moving outward from chin with thumbs up feel", [1, 1, 1, 1, 1]),
    ("Bad", "Flat hand moving from chin and flipping down to palm down", [1, 1, 1, 1, 1]),
    ("I / Me", "Index finger pointing directly at chest", [0, 1, 0, 0, 0]),
    ("You", "Index finger pointing straight forward towards listener", [0, 1, 0, 0, 0]),
    ("Want", "Open hands palms up pulling backward into slightly curved claws", [0.7, 0.7, 0.7, 0.7, 0.7]),
    ("Need", "Curved index finger hook bending firmly downward", [0, 0.6, 0, 0, 0]),
    ("Love", "ILY hand shape (Thumb, index, and pinky extended)", [1, 1, 0, 0, 1]),
    ("Sorry", "A-fist rubbed in slow circle on center of chest", [0, 0, 0, 0, 0]),
    ("Bathroom", "T hand shape shaking gently horizontally", [0.4, 0.4, 0, 0, 0]),
    ("Time", "Index finger tapping back of wrist where watch sits", [0, 1, 0, 0, 0]),
    ("Where", "Index finger raised pointing up shaking side to side", [0, 1, 0, 0, 0]),
    ("When", "Index finger circling and touching tip of opposite index", [0, 1, 0, 0, 0]),
    ("Who", "Thumb touching chin with index wiggling up and down", [1, 1, 0, 0, 0]),
    ("What", "Open palms held out shaking horizontally in question", [1, 1, 1, 1, 1]),
    ("Why", "Hand moving from forehead down into Y shape", [1, 0, 0, 0, 1]),
    ("How", "Curved hands touching back-to-back twisting open and up", [0.8, 0.8, 0.8, 0.8, 0.8]),
    ("Friend", "Index fingers hooked together in interlocking grip", [0, 0.7, 0, 0, 0]),
    ("Family", "F hands making a circular bond touching pinky tips", [1, 0.2, 1, 1, 1]),
    ("Home", "Flat O bunched hand tapping chin then cheekbone", [0.4, 0.4, 0.4, 0.4, 0.4]),
    ("Work", "S fists tapping wrists together repeatedly", [0, 0, 0, 0, 0]),
    ("School", "Flat hands clapping horizontally twice", [1, 1, 1, 1, 1]),
    ("Learn", "Fingers grabbing imaginary knowledge from palm to forehead", [0.5, 0.5, 0.5, 0.5, 0.5]),
    ("Sign", "Index fingers pointing at each other circling backward", [0, 1, 0, 0, 0]),
    ("Voice", "V shape touching throat moving upward and outward", [0, 1, 1, 0, 0]),
    ("Assistant", "L shape supporting right fist from below", [1, 1, 0, 0, 0]),
    ("Happy", "Flat hands sweeping repeatedly upward across chest", [1, 1, 1, 1, 1]),
    ("Sad", "Open hands dropping downward in front of face", [1, 1, 1, 1, 1]),
    ("Hungry", "C hand sliding down the center of chest/throat", [0.6, 0.6, 0.6, 0.6, 0.6]),
    ("Thirsty", "Index finger tracing down throat path", [0, 1, 0, 0, 0]),
    ("Hot", "Claw hand turning quickly outward from mouth", [0.7, 0.7, 0.7, 0.7, 0.7]),
    ("Cold", "S fists held near shoulders shivering/shaking", [0, 0, 0, 0, 0]),
    ("Big / Large", "L hands moving outward horizontally apart", [1, 1, 0, 0, 0]),
    ("Small / Little", "Flat hands held close together facing each other", [1, 1, 1, 1, 1]),
    ("Open", "Flat hands side-by-side parting outward like double doors", [1, 1, 1, 1, 1]),
    ("Close", "Flat hands coming together closing doors", [1, 1, 1, 1, 1]),
    ("Start / Begin", "Index finger twisted like key between fingers of left hand", [0, 1, 0, 0, 0]),
    ("Finish / Done", "Open hands twisting outward fast with flick", [1, 1, 1, 1, 1]),
    ("Again", "Bent right hand diving into left flat palm", [0.6, 0.6, 0.6, 0.6, 0.6]),
    ("Later", "L hand shape nodding forward from wrist like clock hand", [1, 1, 0, 0, 0]),
    ("Now", "Y hands dropped down straight simultaneously", [1, 0, 0, 0, 1])
]

print(f"[1/4] Initialising 50-Word Vocabulary definitions ({len(WORDS_50)} words)...")

# ── 2. Helper: Synthesize 21 MediaPipe Landmarks from Finger Extensions ──
def generate_base_skeleton(finger_ext, word_seed):
    """
    finger_ext: list of 5 floats [thumb, index, middle, ring, pinky]
      where 0.0 = fully curled/closed, 1.0 = fully extended straight out.
    Returns 21 landmarks (63 values) centered at wrist (0,0,0).
    """
    random.seed(word_seed)
    # Wrist is always origin in normalized coordinates
    landmarks = [[0.0, 0.0, 0.0]]
    
    # Palm CMC / base angles for each finger (thumb to pinky)
    angles_xy = [
        (-0.6, 0.3),  # Thumb: extends to bottom-left / sideways
        (-0.25, 0.8), # Index: straight up-left
        (0.0, 0.85),  # Middle: straight up highest
        (0.22, 0.8),  # Ring: straight up-right
        (0.45, 0.7)   # Pinky: up-right angled
    ]
    
    for f_idx, (dx, dy) in enumerate(angles_xy):
        ext = finger_ext[f_idx]
        # Base length of finger segment depending on finger type
        seg_len = 0.15 if f_idx == 0 else (0.22 if f_idx == 2 else 0.19)
        
        # MCP joint (base of finger on palm)
        mcp_x = dx * 0.4
        mcp_y = dy * 0.4
        mcp_z = (random.random() - 0.5) * 0.05
        landmarks.append([mcp_x, mcp_y, mcp_z])
        
        # PIP / PIP / DIP / TIP joints along the finger curve
        curr_x, curr_y, curr_z = mcp_x, mcp_y, mcp_z
        for joint in range(3):
            # If extended (1.0), grows straight along dx, dy. If curled (0.0), bends inward towards palm
            bend_factor = ext * 1.0 + (1.0 - ext) * (-0.3 if joint > 0 else 0.2)
            curr_x += dx * seg_len * bend_factor + (random.random() - 0.5) * 0.01
            curr_y += dy * seg_len * bend_factor + (random.random() - 0.5) * 0.01
            # Curled fingers drop in z (towards palm/camera)
            curr_z += (1.0 - ext) * -0.06 + (random.random() - 0.5) * 0.01
            landmarks.append([curr_x, curr_y, curr_z])
            
    # Flatten [21, 3] -> [63]
    flat = []
    for pt in landmarks:
        flat.extend(pt)
    return np.array(flat, dtype=np.float32)

# Generate canonical centroids dictionary
canonical_dict = {}
centroids_matrix = []
for idx, (word, desc, ext) in enumerate(WORDS_50):
    vec = generate_base_skeleton(ext, word_seed=idx + 100)
    centroids_matrix.append(vec)
    canonical_dict[word] = {
        "id": idx,
        "word": word,
        "description": desc,
        "fingerStates": ext,
        "centroid": vec.tolist()
    }

json_path = os.path.join(OUT_DIR, 'synthetic_50words.json')
with open(json_path, 'w') as f:
    json.dump({"words": canonical_dict, "numWords": 50, "featuresPerFrame": 63}, f, indent=2)
print(f"  Written: {json_path} (50 words with 3D canonical skeletons)")

# ── 3. Synthesize 10,000 Training Samples with Noise & Anatomical Rotations ──
print("\n[2/4] Synthesizing 10,000 noisy anatomical training samples across 50 classes...")
X_data = []
y_data = []

SAMPLES_PER_WORD = 200
for idx, (word, desc, ext) in enumerate(WORDS_50):
    base_vec = centroids_matrix[idx].reshape(21, 3)
    for s in range(SAMPLES_PER_WORD):
        # Apply random 3D rotations + scale + jitter
        theta_z = (random.random() - 0.5) * 0.3 # in-plane tilt
        theta_y = (random.random() - 0.5) * 0.3 # depth tilt
        scale   = 0.8 + random.random() * 0.4
        
        # Rotation matrices
        cz, sz = math.cos(theta_z), math.sin(theta_z)
        Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
        
        cy, sy = math.cos(theta_y), math.sin(theta_y)
        Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
        
        R = Rz @ Ry
        sample_pts = (base_vec @ R.T) * scale
        
        # Add local Gaussian joint jitter (anatomical variance between different people)
        jitter = np.random.normal(loc=0.0, scale=0.018, size=(21, 3))
        # Wrist remains fixed near origin
        jitter[0] = [0, 0, 0]
        
        sample_pts = sample_pts + jitter
        X_data.append(sample_pts.flatten())
        y_data.append(idx)

X_data = np.array(X_data, dtype=np.float32)
y_data = tf.keras.utils.to_categorical(y_data, num_classes=50)
print(f"  Synthesized dataset shape: X={X_data.shape}, y={y_data.shape}")

# ── 4. Train Fast Lightweight Multi-Class DNN for MediaPipe ──────────
print("\n[3/4] Training TF Keras Dense Neural Network on synthetic 50-word coordinates...")
model = tf.keras.Sequential([
    tf.keras.layers.InputLayer(batch_input_shape=(None, 63), dtype='float32', name='mp_input'),
    tf.keras.layers.Dense(128, activation='relu', name='mp_dense_1'),
    tf.keras.layers.BatchNormalization(name='mp_bn_1'),
    tf.keras.layers.Dropout(0.3, name='mp_drop_1'),
    tf.keras.layers.Dense(64, activation='relu', name='mp_dense_2'),
    tf.keras.layers.Dropout(0.2, name='mp_drop_2'),
    tf.keras.layers.Dense(50, activation='softmax', name='mp_output')
])

model.compile(optimizer='adam', loss='categorical_crossentropy', metrics=['accuracy'])
model.fit(X_data, y_data, epochs=15, batch_size=64, verbose=1)

# Evaluate
loss, acc = model.evaluate(X_data, y_data, verbose=0)
print(f"  Training achieved Accuracy: {acc*100:.2f}%")

# ── 5. Convert & Save to TF.js LayersModel Format ────────────────────
print("\n[4/4] Exporting to TF.js format (model.json + shard)...")
# Extract weights for manual write just like convert_model.py to ensure 100% TF.js compatibility
weights_list = []
for layer in model.layers:
    for w in layer.weights:
        wname = w.name
        # clean prefix if any
        if wname.startswith('sequential'):
            wname = '/'.join(wname.split('/')[1:])
        weights_list.append((wname, w.numpy().astype(np.float32)))

buf = io.BytesIO()
manifest_entries = []
offset = 0
for wname, arr in weights_list:
    flat = arr.flatten(order='C').astype('<f4')
    raw = flat.tobytes()
    buf.write(raw)
    manifest_entries.append({
        'name': wname,
        'shape': list(arr.shape),
        'dtype': 'float32'
    })
    offset += len(raw)

bin_path = os.path.join(MP_MODEL_DIR, 'group1-shard1of1.bin')
with open(bin_path, 'wb') as f:
    f.write(buf.getvalue())

# Clean model_config JSON
model_cfg = json.loads(model.to_json())
def clean_keras3(obj):
    if isinstance(obj, dict):
        if obj.get('class_name') == 'DTypePolicy':
            return obj.get('config', {}).get('name', 'float32')
        out = {}
        for k, v in obj.items():
            if k in ('module', 'registered_name', 'build_input_shape'): continue
            if k == 'dtype' and isinstance(v, dict):
                out[k] = v.get('config', {}).get('name', 'float32'); continue
            if k == 'batch_shape':
                out['batch_input_shape'] = v; out['batch_shape'] = v
            else: out[k] = clean_keras3(v)
        return out
    elif isinstance(obj, list): return [clean_keras3(x) for x in obj]
    else: return obj

cleaned_cfg = clean_keras3(model_cfg)
model_json = {
    'format': 'layers-model',
    'generatedBy': 'generate_synthetic_50words.py',
    'convertedBy': 'manual-h5py',
    'modelTopology': {
        'model_config': cleaned_cfg,
        'keras_version': '2.11.0',
        'backend': 'tensorflow'
    },
    'weightsManifest': [{'paths': ['group1-shard1of1.bin'], 'weights': manifest_entries}],
    'userDefinedMetadata': {
        'signature': {
            'inputs': {'mp_input': {'name': 'mp_input', 'dtype': 'DT_FLOAT', 'tensorShape': {'dim': [{'size': '-1'}, {'size': '63'}]}}},
            'outputs': {}
        }
    }
}

json_model_path = os.path.join(MP_MODEL_DIR, 'model.json')
with open(json_model_path, 'w') as f:
    json.dump(model_json, f, indent=2)
print(f"  Written: {json_model_path}")

print("\n============================================================")
print("[SUCCESS] 50-WORD SYNTHETIC DATASET & MEDIAPIPE MODEL READY")
print("============================================================")
