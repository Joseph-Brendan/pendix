import { FEEDBACK_MAX_BYTES, FEEDBACK_MAX_DURATION_SECONDS } from "@pendix/shared/communication"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ApiClientError, apiFetch, type LearnerFeedbackFile } from "../lib/api.js"
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  useToast,
} from "../ui/index.js"

function readDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const element = file.type.startsWith("video/") ? document.createElement("video") : document.createElement("audio")
    const url = URL.createObjectURL(file)
    let settled = false
    const finish = (value: number) => {
      if (settled) return
      settled = true
      URL.revokeObjectURL(url)
      resolve(value)
    }
    const fail = () => {
      if (settled) return
      settled = true
      URL.revokeObjectURL(url)
      reject(new Error("Could not read the recording length."))
    }
    element.preload = "metadata"
    element.onloadedmetadata = () => finish(Math.ceil(element.duration))
    element.onerror = fail
    element.src = url
  })
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? "").replace(/^data:[^;]+;base64,/, ""))
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file."))
    reader.readAsDataURL(file)
  })
}

export function RecordedFeedbackUpload({ reviewId }: { readonly reviewId: string }) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [file, setFile] = useState<File | null>(null)
  const filesQuery = useQuery({
    queryKey: ["mentor-review-feedback", reviewId],
    queryFn: () =>
      apiFetch<{ files: readonly LearnerFeedbackFile[] }>(
        `/me/mentor/reviews/${encodeURIComponent(reviewId)}/feedback`,
      ),
  })
  const uploadMutation = useMutation({
    mutationFn: async (input: File) => {
      if (!/^(audio|video)\//.test(input.type)) {
        throw new Error("Choose an audio or video file.")
      }
      if (input.size > FEEDBACK_MAX_BYTES) {
        throw new Error(`The recording must be ${FEEDBACK_MAX_BYTES / (1024 * 1024)} MB or smaller.`)
      }
      const duration = await readDuration(input)
      if (!Number.isFinite(duration) || duration < 1) {
        throw new Error("Could not read the recording length.")
      }
      if (duration > FEEDBACK_MAX_DURATION_SECONDS) {
        throw new Error(`Recordings must be ${FEEDBACK_MAX_DURATION_SECONDS / 60} minutes or shorter.`)
      }
      const data = await readBase64(input)
      return apiFetch(`/me/mentor/reviews/${encodeURIComponent(reviewId)}/feedback`, {
        method: "POST",
        body: JSON.stringify({
          file_name: input.name,
          content_type: input.type,
          data_base64: data,
          duration_seconds: duration,
        }),
      })
    },
    onSuccess: async () => {
      setFile(null)
      showToast({ title: "Recorded feedback saved", description: "The learner and guardian can play it." })
      await queryClient.invalidateQueries({ queryKey: ["mentor-review-feedback", reviewId] })
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : (error as Error).message
      showToast({ title: "Could not save recording", description: message })
    },
  })

  const files = filesQuery.data?.files ?? []

  return (
    <Card>
      <CardHeader>
        <CardTitle>Recorded feedback</CardTitle>
        <CardDescription>
          Upload audio or video up to {FEEDBACK_MAX_DURATION_SECONDS / 60} minutes and{" "}
          {FEEDBACK_MAX_BYTES / (1024 * 1024)} MB. Playback links expire after 24 hours.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {files.length > 0 ? (
          <div className="flex flex-col gap-2">
            {files.map((item) =>
              item.content_type.startsWith("video/") ? (
                <video key={item.id} controls src={item.playback_url} className="w-full rounded-pendix border border-line" />
              ) : (
                <audio key={item.id} controls src={item.playback_url} className="w-full" />
              ),
            )}
          </div>
        ) : (
          <p className="text-sm text-muted">No recording yet.</p>
        )}
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
            Audio or video file
            <input
              type="file"
              accept="audio/*,video/*"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              className="text-sm text-ink file:mr-3 file:rounded-pendix file:border file:border-line file:bg-white file:px-3 file:py-2 file:text-sm file:font-medium file:text-ink"
            />
          </label>
          <div>
            <Button
              variant="accent"
              onClick={() => {
                if (file) uploadMutation.mutate(file)
              }}
              disabled={uploadMutation.isPending || !file}
            >
              {uploadMutation.isPending ? "Uploading..." : "Upload recording"}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
