import os
import io
import base64
import numpy as np
import tensorflow as tf
import shap
import matplotlib
import matplotlib.pyplot as plt
from flask import Flask, request, jsonify
from flask_cors import CORS
from PIL import Image
from tensorflow.keras.preprocessing.image import img_to_array

# Use 'Agg' backend to prevent matplotlib from trying to open a GUI window
matplotlib.use('Agg')

app = Flask(__name__)
CORS(app)  # This allows your index.html to talk to this python server

# --- 1. CONFIGURATION ---
MODEL_PATH = 'asl_cnn_model.h5' 
CLASS_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 
                'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'space', 'del', 'nothing'] 
# Ensure these match exactly the order from your training generator

# --- 2. LOAD MODEL & SHAP ---
print("Loading Model...")
model = tf.keras.models.load_model(MODEL_PATH)
print("Model Loaded.")

# Initialize SHAP (Using a dummy background for speed)
# In a real scenario, you'd load actual training data here, but for speed we use zeros or random
background = np.random.rand(10, 64, 64, 3).astype('float32') 
explainer = shap.DeepExplainer(model, background)

def prepare_image(image, target_size):
    """Preprocesses the image to match training (Resize & Normalize)"""
    if image.mode != "RGB":
        image = image.convert("RGB")
    image = image.resize(target_size)
    image = img_to_array(image)
    image = np.expand_dims(image, axis=0)
    image = image / 255.0  # Normalize [cite: 144]
    return image

@app.route("/predict", methods=["POST"])
def predict():
    try:
        # 1. Receive Image from Frontend
        data = request.get_json()
        image_data = data['image']
        
        # Decode base64 image
        image_data = image_data.split(",")[1]
        decoded_image = base64.b64decode(image_data)
        image = Image.open(io.BytesIO(decoded_image))

        # 2. Preprocess
        processed_image = prepare_image(image, target_size=(64, 64))

        # 3. Prediction
        preds = model.predict(processed_image)
        pred_idx = np.argmax(preds[0])
        prediction_label = CLASS_LABELS[pred_idx]
        confidence = float(preds[0][pred_idx])

        # 4. SHAP Explanation (XAI Layer)
        # We only run this if confidence is high to save speed, or on every request
        shap_values = explainer.shap_values(processed_image)
        
        # Generate SHAP Plot to a memory buffer
        plt.figure()
        shap.image_plot(shap_values, processed_image, show=False)
        
        # Save plot to a buffer (RAM) instead of a file
        buf = io.BytesIO()
        plt.savefig(buf, format="png", bbox_inches='tight')
        buf.seek(0)
        shap_image_base64 = base64.b64encode(buf.getvalue()).decode('utf-8')
        plt.close()

        # 5. Send Response back to Website
        return jsonify({
            "prediction": prediction_label,
            "confidence": f"{confidence:.2f}",
            "explanation": f"data:image/png;base64,{shap_image_base64}"
        })

    except Exception as e:
        print(f"Error: {e}")
        return jsonify({"error": str(e)})

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=True)