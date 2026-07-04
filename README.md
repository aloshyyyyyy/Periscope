# Periscope

Periscope is a FastAPI application that serves as a bridge for accessing sensor data and device functions securely. It features a modern static frontend and a secure relay API.

## Features
- Serves static frontend for monitoring/health checks.
- secure relay API for sensors: accelerometer, battery, camera, flashlight, gps, microphone, orientation, proximity, speaker, vibration, wifi.
- Token-based bearer authentication.

## Local Setup

1. **Clone the repository:**
   \`\`\`bash
   git clone <repository-url>
   cd Periscope
   \`\`\`

2. **Create and activate a virtual environment (optional but recommended):**
   \`\`\`bash
   python3 -m venv venv
   source venv/bin/activate  # On macOS/Linux
   # .\venv\Scripts\activate # On Windows
   \`\`\`

3. **Install dependencies:**
   \`\`\`bash
   pip install -r requirements.txt
   \`\`\`

4. **Environment Variables:**
   Copy the example environment file and fill in your secrets.
   \`\`\`bash
   cp .env.example .env
   \`\`\`
   Edit `.env` to include your `PERISCOPE_TOKEN` and `BRIDGE_SECRET`.

5. **Run the Application:**
   \`\`\`bash
   uvicorn main:app --host 0.0.0.0 --port 8001 --reload
   \`\`\`

## Production Deployment (Docker)

You can easily deploy Periscope using Docker.

1. **Build the Docker Image:**
   \`\`\`bash
   docker build -t periscope:latest .
   \`\`\`

2. **Run the Container:**
   Make sure you have your `.env` file ready.
   \`\`\`bash
   docker run -d --name periscope_app -p 8001:8001 --env-file .env periscope:latest
   \`\`\`
   
## Environment Variables

- `PERISCOPE_TOKEN`: Bearer token used for client-side API authentication.
- `BRIDGE_SECRET`: Shared secret used to authenticate with the internal Bridge.
