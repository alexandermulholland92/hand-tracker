// OpenMVS's four tools a 3D model is built with, as one program for phones (each tool's own main, renamed as it's
// compiled: .github/android-photogrammetry/prepare.py):
//   openmvs InterfaceCOLMAP|DensifyPointCloud|ReconstructMesh|TextureMesh <that tool's own arguments>
#include <cstdio>
#include <cstring>

int InterfaceCOLMAP_main(int argc, const char** argv);
int DensifyPointCloud_main(int argc, const char** argv);
int ReconstructMesh_main(int argc, const char** argv);
int TextureMesh_main(int argc, const char** argv);

int main(int argc, char** argv) {
	static const struct {
		const char* name;
		int (*run)(int, const char**);
	} tools[] = {
		{"InterfaceCOLMAP", InterfaceCOLMAP_main},
		{"DensifyPointCloud", DensifyPointCloud_main},
		{"ReconstructMesh", ReconstructMesh_main},
		{"TextureMesh", TextureMesh_main},
	};
	if (argc > 1)
		for (const auto& tool : tools)
			if (std::strcmp(argv[1], tool.name) == 0)
				return tool.run(argc - 1, const_cast<const char**>(argv + 1));
	std::fprintf(stderr, "openmvs InterfaceCOLMAP|DensifyPointCloud|ReconstructMesh|TextureMesh <its arguments>\n");
	return 2;
}
