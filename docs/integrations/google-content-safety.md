# Google Content Safety API

The Content Safety API is an AI classifier which issues a Child Safety prioritization recommendation on content sent to it.

## Requirements

Content Safety API users must conduct their own manual review in order to determine whether to take action on the content, and comply with applicable local reporting laws.

Industry and civil society third parties seeking to protect their platform against abuse can [apply to access the Content Safety API](https://protectingchildren.google/toolkit-interest-form/?roost-coop). Mention in your application that you are using the Coop review tool. Applications are subject to approval and require accepting Google's terms and conditions.

Coop currently supports image and video classification through the Google Content Safety API.

## Response

The response contains 1 of 5 priorities:

| Priority ENUM |
| ------------- |
| VERY_LOW      |
| LOW           |
| MEDIUM        |
| HIGH          |
| VERY_HIGH     |

The higher the priority, the more likely the image may be abusive content. However, this is an indication and not a confirmation of it. **You must always do a manual review to confirm and avoid false positives.** As such, this signal is only available for manual routing rules and not automated action rules.

## Images

### File Types

The following file types are allowed:

- BMP
- GIF
- ICO
- JPEG
- PNG
- PPM
- TIFF
- WEBP

### Best Practices

- It is recommended for the image resolution to be around 640x480 pixels (about 300k pixels) for best performance.

- If you have an image smaller than 300K pixels, do NOT resize it to a larger image as it introduces noise and does not improve performance.

- For images larger than 300K pixels you may consider resizing them to 300K. The performance is not expected to degrade in this case.

- It is generally suggested to compress your images with some quality-preserving codec (for example WEBP or JPEG with 90+ quality) to reduce request size.

### Limitations

- Up to 32 images can be sent at a time.
- Image must be in one of the formats listed above.
- Total JSON body can't exceed 10MB in size.
- **Maximum QPS**: 200.

## Videos

### Encoding

Videos must be encoded in the following way, which reduces the video's size significantly without losing too much quality. Without this encoding, the video will not be accepted. It is recommend to use ffmpeg to do this.

```sh
ffmpeg -ss $start_timestamp -i $your_input_file -c:v libsvtav1 -crf 36 -c:a libopus -b:a 8k -filter:v "fps=1:round=up,scale=288:288" output_file.webm
```

This is what the command above is doing:

- `ss start_timestamp`: This will force ffmpeg to start processing the video from the specified start_timestamp. Google recommends using this option as it protects you from potential attacks that assume only frames at perfectly round seconds will be read (e.g. the frames at 0 second and 0 milliseconds, 1 seconds and 0 milliseconds, etc). We recommend picking a negative timestamp between -1 and 0 and using the same for all videos. An example is -ss -0.132 to always start from the -132th millisecond of the video. A negative timestamp ensures that a frame between 0 and 1 seconds is always selected.
- `c:v libsvtav1`: Encodes video using the AV1 codec.
- `crf 36`: Sets constant rate factor to 36. Higher is a stronger compression.
- `c:a libopus`: Encodes audio using the OPUS codec.
- `b:a 8k`: Reduces audio bitrate to 8k.
- `filter:v 'fps=1:round=up,scale=288:288'`: Reduces video FPS to 1 and resizes the video resolution to 288x288. round=up ensures that for videos shorter than 0.5s at least one frame is selected.
- `output_file.webm`: Outputs to file output_file.webm using the WEBM container.

Because this encoding does decrease the quality of the video, you may want to send both the original and the encoded video to Coop so that manual moderation can include the full quality.

### Limitations

- Only upload a single video per request. Batching is not supported.
- Video must be re-encoded according to criteria above.
- Total JSON body can't exceed 10MB in size.
- **Maximum QPS**: 100.
