use ditherette_wasm::{
    image::{ImageDimensions, ImageView, ImageViewMut, Rgba8},
    spec::resize::{
        common::alignment::ResizeAnchor,
        scalar::{
            convolution::SupportPolicy, lanczos::resize_lanczos3_into,
            trilinear::resize_trilinear_into,
        },
    },
};

#[test]
fn scale_aware_lanczos_preserves_constant_images() {
    let source_dimensions = ImageDimensions::new(4, 4).unwrap();
    let output_dimensions = ImageDimensions::new(1, 1).unwrap();
    let mut source = Vec::new();
    for _ in 0..source_dimensions.pixel_count().unwrap() {
        source.extend_from_slice(&[50, 80, 120, 255]);
    }
    let mut output = [0; 4];

    resize_lanczos3_into(
        ImageView::<Rgba8>::packed(&source, source_dimensions).unwrap(),
        ImageViewMut::<Rgba8>::packed(&mut output, output_dimensions).unwrap(),
        ResizeAnchor::Center,
        SupportPolicy::ScaleAware,
    );

    assert_eq!(output, [50, 80, 120, 255]);
}

#[test]
fn trilinear_preserves_constant_images_through_mip_policy() {
    let source_dimensions = ImageDimensions::new(4, 4).unwrap();
    let output_dimensions = ImageDimensions::new(1, 1).unwrap();
    let mut source = Vec::new();
    for _ in 0..source_dimensions.pixel_count().unwrap() {
        source.extend_from_slice(&[50, 80, 120, 255]);
    }
    let mut output = [0; 4];

    resize_trilinear_into(
        ImageView::<Rgba8>::packed(&source, source_dimensions).unwrap(),
        ImageViewMut::<Rgba8>::packed(&mut output, output_dimensions).unwrap(),
        ResizeAnchor::Center,
    );

    assert_eq!(output, [50, 80, 120, 255]);
}
