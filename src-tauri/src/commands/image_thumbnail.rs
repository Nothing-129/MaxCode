use std::io::Cursor;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::{
    codecs::{jpeg::JpegDecoder, png::PngDecoder, webp::WebPDecoder},
    metadata::Orientation,
    DynamicImage, ImageDecoder, ImageFormat,
};

const PREVIEW_EDGE: u32 = 768;
const MAX_DECODED_BYTES: u64 = 64 * 1024 * 1024;

/// Original reads (including small images and animations) keep the plain base64
/// response. Only a smaller preview is tagged with its own MIME as a data URL.
pub(super) fn encode_file(bytes: &[u8], thumbnail: bool) -> String {
    if thumbnail && bytes.len() > 32 * 1024 {
        if let Some((format, preview)) = thumbnail_bytes(bytes) {
            if preview.len() < bytes.len() {
                return format!(
                    "data:{};base64,{}",
                    format.to_mime_type(),
                    STANDARD.encode(preview)
                );
            }
        }
    }
    STANDARD.encode(bytes)
}

fn thumbnail_bytes(bytes: &[u8]) -> Option<(ImageFormat, Vec<u8>)> {
    let input = Cursor::new(bytes);
    match image::guess_format(bytes).ok()? {
        ImageFormat::Png => {
            let decoder = PngDecoder::new(input).ok()?;
            if decoder.is_apng().ok()? {
                return None;
            }
            resize(decoder, ImageFormat::Png)
        }
        ImageFormat::Jpeg => resize(JpegDecoder::new(input).ok()?, ImageFormat::Jpeg),
        ImageFormat::WebP => {
            let decoder = WebPDecoder::new(input).ok()?;
            if decoder.has_animation() {
                return None;
            }
            resize(decoder, ImageFormat::WebP)
        }
        _ => None,
    }
}

fn resize(mut decoder: impl ImageDecoder, format: ImageFormat) -> Option<(ImageFormat, Vec<u8>)> {
    let (width, height) = decoder.dimensions();
    if width.max(height) <= PREVIEW_EDGE || decoder.total_bytes() > MAX_DECODED_BYTES {
        return None;
    }
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut preview = DynamicImage::from_decoder(decoder)
        .ok()?
        .thumbnail(PREVIEW_EDGE, PREVIEW_EDGE);
    preview.apply_orientation(orientation);
    let mut output = Cursor::new(Vec::new());
    preview.write_to(&mut output, format).ok()?;
    Some((format, output.into_inner()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{GenericImageView, ImageBuffer, Rgb};

    #[test]
    fn large_screenshot_has_a_smaller_preview_and_an_exact_original() {
        let raster = ImageBuffer::from_fn(1600, 900, |x, y| {
            Rgb([(x * y) as u8, ((x + 7) * y) as u8, (x ^ y) as u8])
        });
        let mut encoded = Cursor::new(Vec::new());
        DynamicImage::ImageRgb8(raster)
            .write_to(&mut encoded, ImageFormat::Png)
            .unwrap();
        let bytes = encoded.into_inner();
        let preview = encode_file(&bytes, true);
        let thumbnail = STANDARD
            .decode(preview.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        assert!(thumbnail.len() < bytes.len());
        assert_eq!(
            image::load_from_memory(&thumbnail).unwrap().dimensions(),
            (768, 432)
        );
        assert_eq!(STANDARD.decode(encode_file(&bytes, false)).unwrap(), bytes);
    }

    #[test]
    fn small_files_and_formats_without_a_thumbnail_keep_their_bytes() {
        for bytes in [
            b"small image".to_vec(),
            [b"GIF89a".as_slice(), &vec![0; 40_000]].concat(),
        ] {
            assert_eq!(encode_file(&bytes, true), STANDARD.encode(bytes));
        }
    }
}
