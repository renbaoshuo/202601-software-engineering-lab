from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse

from .agent import AgentRequest, diagnosis_events
from .contracts import InspectSampleRequest, InspectSampleResult, RunRequest, RunResult
from .models import Compatibility, ModelConfig, check_model
from .sample_builder import BuildSampleRequest, BuildSampleResult, build_sample_db
from .sandbox import execute_sql, inspect_sample

app = FastAPI(title="QueryPilot API")


@app.exception_handler(RequestValidationError)
async def invalid_request(_request: Request, exc: RequestValidationError) -> JSONResponse:
    return JSONResponse(status_code=422, content={"detail": [
        {"type": error["type"], "loc": error["loc"], "msg": error["msg"]} for error in exc.errors()
    ]})


@app.get("/api/hello")
def hello():
    return {"message": "Hello from FastAPI"}


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/sample/inspect")
def inspect_sample_endpoint(request: InspectSampleRequest) -> InspectSampleResult:
    return inspect_sample(request.seed_sql)


@app.post("/api/sample/build")
async def build_sample_endpoint(request: BuildSampleRequest) -> BuildSampleResult:
    return await build_sample_db(request)


@app.post("/api/sql/run")
def run_sql(request: RunRequest) -> RunResult:
    return execute_sql(request.seed_sql, request.sql)


@app.post("/api/model/test")
async def test_model(config: ModelConfig) -> Compatibility:
    return await check_model(config)


@app.post("/api/agent/chat", response_class=StreamingResponse)
async def agent_chat(request: AgentRequest) -> StreamingResponse:
    return StreamingResponse(
        diagnosis_events(request), media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
