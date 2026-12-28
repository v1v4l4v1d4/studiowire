package console

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type messageFields struct {
	To         string  `json:"to"`
	Body       string  `json:"body"`
	Key        string  `json:"key"`
	CommentIDs []int64 `json:"comment_ids"`
}

type messageRequest struct {
	messageFields
	Images []studio.ImageUpload `json:"images"`
}

// Multipart carries a JSON "message" field and repeated binary "images" parts.
// Keep JSON requests working for text, comments and older clients.
func messageBody(c *app.RequestContext) (messageRequest, error) {
	var q messageRequest
	invalid := errors.New("请求格式错误")
	kind, params, err := mime.ParseMediaType(string(c.Request.Header.ContentType()))
	if kind != "multipart/form-data" {
		if !decodeJSON(c.Request.Body(), &q) {
			return q, invalid
		}
		return q, nil
	}
	if err != nil || params["boundary"] == "" || len(params["boundary"]) > 70 {
		return q, invalid
	}
	r := multipart.NewReader(bytes.NewReader(c.Request.Body()), params["boundary"])
	seen := false
	for {
		part, err := r.NextRawPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return q, invalid
		}
		switch part.FormName() {
		case "message":
			const limit = 128 << 10
			data, err := io.ReadAll(io.LimitReader(part, limit+1))
			if seen || err != nil || len(data) > limit || !decodeJSON(data, &q.messageFields) {
				return q, invalid
			}
			seen = true
		case "images":
			if len(q.Images) >= studio.MaxAttachmentsPerMessage {
				return q, fmt.Errorf("单条消息最多附加 %d 个附件", studio.MaxAttachmentsPerMessage)
			}
			fileName := part.FileName()
			data, err := io.ReadAll(io.LimitReader(part, studio.MaxUploadPartBytes+1))
			if err != nil {
				return q, invalid
			}
			if len(data) > studio.MaxUploadPartBytes {
				return q, studio.OversizeUploadError(data, fileName)
			}
			q.Images = append(q.Images, studio.ImageUpload{Name: fileName, Raw: data})
		default:
			return q, invalid
		}
	}
	if !seen || len(q.Images) == 0 {
		return q, invalid
	}
	return q, nil
}
