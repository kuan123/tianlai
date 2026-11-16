import {
	BufferAttribute,
	BufferGeometry,
} from 'three';

function toTrianglesDrawMode(geometry, drawMode) {
	if (drawMode === 2) {
		console.error('THREE.BufferGeometryUtils.toTrianglesDrawMode(): Defined as 2 but not supported.');
		return geometry;
	}

	const index = geometry.getIndex();
	let positionAttribute = geometry.getAttribute('position');

	if (index === null) {
		// no index buffer, assume non-indexed geometry
		const numberOfTriangles = positionAttribute.count / 3;
		const indices = [];
		for (let i = 0; i < numberOfTriangles; i++) {
			indices.push(i, i + 1, i + 2);
		}
		const newGeometry = geometry.clone();
		newGeometry.setIndex(indices);
		return newGeometry;
	}

	const numberOfTriangles = index.count / 3;
	const indices = [];
	for (let i = 0; i < numberOfTriangles; i++) {
		const a = index.getX(i * 3);
		const b = index.getX(i * 3 + 1);
		const c = index.getX(i * 3 + 2);
		indices.push(a, b, c);
	}
	const newGeometry = geometry.clone();
	newGeometry.setIndex(indices);
	return newGeometry;
}

export { toTrianglesDrawMode };
