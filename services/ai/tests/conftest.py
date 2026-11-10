import os
import sys

# Ensure services/ai is on sys.path for all pytest tests
AI_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if AI_DIR not in sys.path:
    sys.path.insert(0, AI_DIR)
