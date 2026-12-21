from datetime import datetime
from typing import Literal, Optional
from pydantic import BaseModel, ConfigDict, Field


class UserOut(BaseModel):
    id: int
    name: str
    email: str

    model_config = ConfigDict(from_attributes=True)


class ShareOut(BaseModel):
    user_id: int
    email: str
    name: str
    role: Literal["viewer", "editor"]

    model_config = ConfigDict(from_attributes=True)


class DocumentSummary(BaseModel):
    id: int
    title: str
    owner_id: int
    owner_name: str = ""
    owner_email: str
    access_type: Literal["owner", "shared"]
    role: Literal["owner", "viewer", "editor"]
    last_edited_by_email: Optional[str] = None
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class DocumentDetail(DocumentSummary):
    content_html: str
    shares: list[ShareOut] = []


class DocumentCreate(BaseModel):
    title: str = Field(default="Untitled Document", min_length=1, max_length=255)
    content_html: str = Field(default="<p></p>")


class DocumentUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=255)
    content_html: Optional[str] = None


class ShareCreate(BaseModel):
    user_email: str
    role: Literal["viewer", "editor"] = "editor"


class ActivityLogOut(BaseModel):
    id: int
    document_id: Optional[int] = None
    document_title: str
    actor_email: str
    action: str
    details: str
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)