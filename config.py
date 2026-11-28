import os
from pathlib import Path
from dotenv import load_dotenv
ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / '.env')
BASE_URL = os.getenv('LLM_BASE_URL', 'https://api.literouter.com/v1')
MODEL = os.getenv('LLM_MODEL', 'deepseek-v4.1-flash:free')
FUZZY_THRESHOLD = 85
LOCATE_THRESHOLD = 90
WINDOW_TOLERANCE = .10
TEMPERATURE = 0
MAX_TOKENS = 2000
JSON_RETRIES = 2
TIMEOUT = 60
CHUNK_SIZE = 3500
CANDIDATE_LIMIT = 90
TOP_MATCHES = 3
IOU_THRESHOLD = .5
PAGE_CHARS = 1800
TYPES = {'spelling':'Орфография','punctuation':'Пунктуация','fio':'Справочник: ФИО','position':'Справочник: должность','toponym':'Справочник: топоним','organization':'Справочник: организация','grammar':'Грамматика','unknown_word':'Вне словаря'}
MIN_REQUEST_INTERVAL = 5.5
COOLDOWN_RETRIES = 2
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_UNPACKED_BYTES = 50 * 1024 * 1024
MAX_ZIP_ENTRIES = 2000
MAX_TEXT_CHARS = 40000
MAX_PDF_PAGES = 40
MAX_HISTORY = 10
LOCAL_REF_THRESHOLD = 92
LOCAL_REF_MARGIN = 5
