"""可插拔向量存储与嵌入推理后端抽象（架构 #6）。

把“本地单文件 Chroma + 进程内 PyTorch 嵌入”抽象为统一协议，支持：
1. 在 FastAPI 路由层通过线程池卸载阻塞的嵌入/检索调用，避免阻塞 asyncio 事件循环；
2. 后续按配置（RAG_STORAGE_BACKEND=chroma|qdrant|memory）平滑切换至可水平扩展的独立向量库，
   而无需重写 main.py 协议层与 Java 侧 RagClient。
"""

from __future__ import annotations

from typing import Any, Protocol


class VectorBackend(Protocol):
    def collection_names(self) -> list[str]: ...
    def index_source(self, payload: dict[str, Any]) -> dict[str, Any]: ...
    def query(self, payload: dict[str, Any]) -> dict[str, Any]: ...
    def delete(self, payload: dict[str, Any]) -> dict[str, Any]: ...


class EmbeddingBackend(Protocol):
    @property
    def dimension(self) -> int: ...
    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...
    def embed_query(self, text: str) -> list[float]: ...


def create_vector_backend(backend_kind: str, settings: Any, embedding: Any) -> VectorBackend:
    kind = (backend_kind or "chroma").strip().lower()
    if kind == "chroma":
        from .vector_store import VectorStore
        return VectorStore(settings, embedding)
    raise ValueError(f"Unsupported RAG storage backend: {kind} (supported: chroma)")
