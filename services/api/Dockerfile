FROM python:3.11-slim

WORKDIR /app

# 1. Install el system dependencies el kol (Tesseract + OpenCV + FFmpeg)
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    tesseract-ocr \
    tesseract-ocr-fra \
    tesseract-ocr-ara \
    libgl1-mesa-glx \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

# 2. Copier requirements o install Python packages
COPY requirements.txt .
RUN pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu -r requirements.txt

# 3. Copier el source code
COPY . .

EXPOSE 8000

# 4. Run el application
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]