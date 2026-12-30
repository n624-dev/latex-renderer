# MCP catalogue measurements

These historical figures isolate the schema compaction change. They predate the current listing format. Each tool now repeats its title in the annotations. Top-level parameters state their types directly, without a schema reference, and unions list their alternatives. The gateway rows show full permissions. The 74-tool row corresponds to the default. The 77-tool row includes the three optional native uploads for eligible profiles. Use `tools/list` for the actual connection.

The largest direct reply fell by 29,658 bytes (15.43%). Russian was largest both times. The gateway uses English and publishes output schemas only for `get_profile` and `get_render_artifacts`.

| Complete reply | Tools | Before | After | Saved |
| --- | ---: | ---: | ---: | ---: |
| Direct, Russian | 75 | 192154 | 162496 | 29658 |
| Gateway | 74 | 76950 | 76218 | 732 |
| Gateway with native uploads | 77 | 80726 | 79775 | 951 |

## Method

Baseline `142c4b912` already shared fragments within each schema. These are definition-based measurements in UTF-8 bytes with a 20 MiB upload limit. Count the compact JSON-RPC 2.0 reply with ID 1 and a single `result.tools` array. Transport headers and event framing are excluded. CI checks the actual SDK replies.

To reproduce the historical figures for direct connections, use `rendererMcpToolDefinitions` with each display locale and `withSourceDownloads`. Include attachment import and operator verification. Serialize both Standard Schema projections for draft 2020-12. For the gateway, measure the tool array after public ID substitution, with and without the three native uploads. For current totals, include the final `listedMcpTool` projection on both paths.

| Component | Direct before | Direct after | Gateway with uploads before | Gateway with uploads after |
| --- | ---: | ---: | ---: | ---: |
| Input schemas | 36702 | 35970 | 39531 | 38580 |
| Output schemas | 116046 | 87120 | 7281 | 7281 |
| Tool descriptions | 15110 | 15110 | 11742 | 11742 |
| Titles | 4043 | 4043 | 2498 | 2498 |
| `_meta` | 4752 | 4752 | 4851 | 4851 |
| Annotations | 6725 | 6725 | 7019 | 7019 |
| Names, JSON syntax and envelope | 8776 | 8776 | 7804 | 7804 |

The original direct list spent 20,055 bytes on error schemas alone. The same 213-byte error occurred 58 times and the 465-byte quota variant occurred 14 times. Each tool must remain readable on its own, so these cannot share one definition across tools. Nested type details accounted for most of the savings. The server still validates the full Zod schemas.

Repeated descriptions were a smaller cost. The 99-byte replay instruction occurred five times and the 132-byte conditions version instruction occurred three times. Both help callers use the corresponding argument. There were no identical tool titles and descriptions. At the time, only the three native uploads repeated their titles in annotations. All titles, descriptions and annotations were retained.

## Direct replies by display locale

| Locale | Before | After |
| --- | ---: | ---: |
| en | 186954 | 157296 |
| ja | 190353 | 160695 |
| zh-CN | 187300 | 157642 |
| ko | 189315 | 159657 |
| es | 188828 | 159170 |
| pt | 188644 | 158986 |
| fr | 189457 | 159799 |
| de | 188926 | 159268 |
| it | 188783 | 159125 |
| ru | 192154 | 162496 |
| tr | 188918 | 159260 |
| pl | 188466 | 158808 |
| cs | 188254 | 158596 |
| nl | 188682 | 159024 |
| sv | 188048 | 158390 |
| no | 187913 | 158255 |
| da | 187893 | 158235 |
| fi | 188557 | 158899 |

## Per-tool breakdown

Component columns show the baseline. Schema, metadata and annotation sizes include their JSON syntax. Title and description sizes count the text alone. Repeated counts exact description text beyond its first occurrence in definition order, including field descriptions inside schemas. It overlaps the other columns. Before and after count the complete tool object.

### Direct, Russian

| Tool | Before | Input | Output | Description | Title | `_meta` | Annotations | Repeated | After |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `get_render_manifest` | 10081 | 249 | 9148 | 345 | 76 | 61 | 89 | 0 | 7622 |
| `check_document_requirements` | 5410 | 1804 | 3011 | 268 | 56 | 61 | 89 | 0 | 4732 |
| `create_render` | 5073 | 1958 | 2621 | 181 | 52 | 63 | 91 | 0 | 3944 |
| `get_render_quality_report` | 4715 | 266 | 4041 | 108 | 31 | 61 | 89 | 0 | 3684 |
| `request_render_quality_report` | 4673 | 208 | 4045 | 114 | 32 | 61 | 90 | 0 | 3642 |
| `compare_render_quality` | 4616 | 373 | 3711 | 222 | 44 | 61 | 89 | 0 | 3765 |
| `search_fonts` | 4613 | 984 | 2527 | 796 | 50 | 61 | 89 | 0 | 3714 |
| `get_render_artifacts` | 4512 | 237 | 3808 | 120 | 83 | 61 | 89 | 0 | 3156 |
| `render_project_revision` | 4430 | 1314 | 2631 | 139 | 75 | 63 | 91 | 206 | 3441 |
| `apply_project_changes` | 4326 | 1669 | 2123 | 226 | 41 | 63 | 89 | 0 | 3744 |
| `record_project_pdf_review` | 4258 | 2220 | 1507 | 218 | 40 | 63 | 91 | 0 | 3823 |
| `probe_document_requirements` | 4033 | 926 | 2177 | 594 | 62 | 63 | 90 | 57 | 3791 |
| `get_project_revision_downloads` | 4027 | 288 | 3082 | 341 | 42 | 61 | 89 | 0 | 3233 |
| `get_attached_pdf_inspection` | 3809 | 587 | 2758 | 153 | 39 | 61 | 90 | 0 | 3033 |
| `update_project_output_retention` | 3808 | 644 | 2144 | 686 | 56 | 63 | 90 | 0 | 3066 |
| `import_source_attachment` | 3577 | 995 | 1537 | 657 | 81 | 100 | 89 | 0 | 3136 |
| `retry_svg_render` | 3521 | 222 | 2624 | 350 | 62 | 63 | 90 | 0 | 2532 |
| `retry_render` | 3437 | 321 | 2620 | 163 | 73 | 63 | 91 | 99 | 2448 |
| `get_project` | 3170 | 250 | 2458 | 149 | 58 | 61 | 89 | 0 | 2162 |
| `get_render_preview_crop` | 3094 | 803 | 1760 | 224 | 39 | 61 | 90 | 0 | 2599 |
| `request_attached_pdf_inspection` | 3005 | 486 | 2088 | 102 | 23 | 92 | 89 | 0 | 2559 |
| `get_render_status` | 2984 | 139 | 2373 | 128 | 83 | 61 | 89 | 0 | 2075 |
| `update_project_file` | 2951 | 1122 | 1327 | 170 | 65 | 63 | 91 | 231 | 2495 |
| `cancel_render` | 2905 | 139 | 2369 | 83 | 54 | 63 | 90 | 0 | 1996 |
| `get_project_output_retention` | 2834 | 209 | 2141 | 122 | 90 | 61 | 89 | 0 | 2092 |
| `get_project_storage_usage` | 2622 | 187 | 2057 | 86 | 23 | 61 | 89 | 0 | 2172 |
| `delete_project_file` | 2613 | 789 | 1327 | 168 | 63 | 63 | 90 | 231 | 2241 |
| `get_render_diagnostics` | 2567 | 321 | 1737 | 142 | 101 | 61 | 89 | 0 | 2065 |
| `get_renderer_capabilities` | 2514 | 62 | 1940 | 153 | 90 | 61 | 89 | 0 | 1975 |
| `get_project_document_state` | 2459 | 605 | 1344 | 196 | 44 | 61 | 89 | 0 | 2126 |
| `locate_render_source` | 2426 | 778 | 1212 | 119 | 52 | 61 | 90 | 0 | 2236 |
| `update_project_final_version` | 2364 | 552 | 911 | 580 | 47 | 63 | 89 | 0 | 2179 |
| `get_project_revision_jobs` | 2362 | 757 | 1096 | 211 | 29 | 61 | 89 | 150 | 2080 |
| `save_project_draft` | 2351 | 876 | 1039 | 137 | 34 | 63 | 90 | 78 | 2127 |
| `get_render_preview_pages` | 2312 | 802 | 987 | 207 | 47 | 61 | 90 | 0 | 2130 |
| `list_project_pdf_reviews` | 2251 | 218 | 1601 | 139 | 25 | 61 | 89 | 0 | 1816 |
| `create_source` | 2166 | 525 | 1158 | 147 | 76 | 63 | 90 | 0 | 1845 |
| `update_project_document_conditions` | 2157 | 832 | 829 | 176 | 38 | 63 | 91 | 0 | 2080 |
| `get_source_attachment_status` | 2126 | 157 | 1391 | 241 | 63 | 63 | 89 | 161 | 1771 |
| `read_render_log` | 2122 | 646 | 795 | 398 | 24 | 61 | 89 | 0 | 1916 |
| `attach_project_revision` | 2088 | 797 | 792 | 154 | 74 | 63 | 91 | 0 | 1944 |
| `apply_project_revision_cleanup` | 2087 | 352 | 1021 | 396 | 42 | 63 | 89 | 0 | 1950 |
| `open_project_draft` | 2070 | 460 | 1150 | 155 | 40 | 63 | 90 | 0 | 1709 |
| `update_source_file` | 2031 | 544 | 980 | 144 | 98 | 63 | 90 | 0 | 1710 |
| `get_render_preview` | 1973 | 685 | 847 | 86 | 93 | 61 | 89 | 190 | 1779 |
| `get_project_revision_diff` | 1973 | 526 | 835 | 260 | 83 | 61 | 89 | 0 | 1915 |
| `plan_project_revision_cleanup` | 1808 | 285 | 1082 | 128 | 40 | 61 | 89 | 0 | 1720 |
| `get_render_preview_sheet` | 1723 | 411 | 900 | 97 | 46 | 61 | 90 | 0 | 1640 |
| `list_authoring_profiles` | 1715 | 62 | 1232 | 110 | 44 | 61 | 89 | 0 | 1528 |
| `delete_source_file` | 1690 | 211 | 980 | 147 | 86 | 63 | 91 | 0 | 1453 |
| `list_projects` | 1689 | 160 | 1064 | 140 | 68 | 61 | 89 | 0 | 1453 |
| `get_project_revision_file` | 1670 | 361 | 791 | 210 | 39 | 61 | 89 | 0 | 1670 |
| `begin_source_upload` | 1648 | 219 | 920 | 175 | 67 | 63 | 91 | 0 | 1459 |
| `render_project_draft` | 1624 | 399 | 769 | 159 | 29 | 63 | 91 | 0 | 1544 |
| `list_project_revision_files` | 1623 | 350 | 779 | 185 | 38 | 61 | 89 | 0 | 1561 |
| `get_project_revision_cleanup_status` | 1567 | 218 | 784 | 204 | 82 | 61 | 89 | 0 | 1428 |
| `get_project_final_version` | 1527 | 151 | 908 | 170 | 29 | 61 | 89 | 0 | 1342 |
| `get_project_draft_file` | 1511 | 368 | 698 | 140 | 39 | 61 | 89 | 0 | 1511 |
| `get_project_draft` | 1464 | 151 | 906 | 118 | 28 | 61 | 89 | 0 | 1237 |
| `get_authoring_guide` | 1424 | 324 | 564 | 244 | 29 | 61 | 89 | 0 | 1398 |
| `upload_source_chunk` | 1399 | 293 | 668 | 123 | 48 | 63 | 91 | 0 | 1290 |
| `verify_attachment_delivery_origin` | 1382 | 403 | 474 | 166 | 33 | 90 | 89 | 0 | 1382 |
| `finalize_source_upload` | 1364 | 148 | 732 | 135 | 80 | 63 | 90 | 0 | 1207 |
| `adopt_project_revision` | 1312 | 357 | 513 | 145 | 27 | 63 | 91 | 0 | 1312 |
| `get_source_upload_status` | 1279 | 148 | 700 | 137 | 24 | 63 | 89 | 0 | 1155 |
| `protect_project_revision` | 1253 | 274 | 530 | 142 | 35 | 63 | 91 | 0 | 1253 |
| `rename_project` | 1208 | 227 | 526 | 131 | 62 | 63 | 91 | 0 | 1162 |
| `create_project` | 1197 | 234 | 494 | 157 | 50 | 63 | 91 | 0 | 1166 |
| `search_packages` | 1163 | 184 | 590 | 82 | 48 | 61 | 89 | 0 | 1082 |
| `check_fonts` | 1156 | 190 | 547 | 108 | 56 | 61 | 89 | 0 | 1109 |
| `check_packages` | 1143 | 190 | 553 | 80 | 62 | 61 | 89 | 0 | 1096 |
| `delete_project` | 1134 | 151 | 519 | 153 | 50 | 63 | 90 | 0 | 1103 |
| `create_source_ref` | 1098 | 148 | 491 | 97 | 97 | 63 | 91 | 0 | 1098 |
| `delete_render` | 1042 | 139 | 479 | 112 | 52 | 63 | 90 | 0 | 1042 |
| `get_profile` | 725 | 62 | 173 | 161 | 62 | 73 | 89 | 0 | 725 |

### Gateway with native uploads

| Tool | Before | Input | Output | Description | Title | `_meta` | Annotations | Repeated | After |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `get_render_artifacts` | 7838 | 262 | 7165 | 120 | 27 | 61 | 89 | 0 | 7838 |
| `record_project_pdf_review` | 2716 | 2201 | 0 | 218 | 40 | 63 | 91 | 0 | 2716 |
| `check_document_requirements` | 2364 | 1785 | 0 | 268 | 56 | 61 | 89 | 0 | 2332 |
| `create_render` | 2350 | 1947 | 0 | 132 | 26 | 63 | 91 | 0 | 2210 |
| `apply_project_changes` | 2204 | 1686 | 0 | 226 | 41 | 63 | 89 | 0 | 2120 |
| `probe_document_requirements` | 1701 | 926 | 0 | 455 | 62 | 63 | 90 | 0 | 1701 |
| `render_project_revision` | 1678 | 1333 | 0 | 61 | 29 | 63 | 91 | 206 | 1678 |
| `import_source_attachment` | 1661 | 995 | 0 | 331 | 44 | 100 | 89 | 0 | 1608 |
| `search_fonts` | 1608 | 881 | 0 | 465 | 22 | 61 | 89 | 0 | 1608 |
| `update_project_file` | 1530 | 1141 | 0 | 115 | 23 | 63 | 91 | 231 | 1446 |
| `import_attached_source_files` | 1473 | 935 | 0 | 211 | 28 | 63 | 130 | 0 | 1400 |
| `update_project_final_version` | 1398 | 513 | 0 | 580 | 47 | 63 | 89 | 0 | 1398 |
| `read_render_log` | 1330 | 665 | 0 | 398 | 24 | 61 | 89 | 0 | 1298 |
| `get_render_preview_pages` | 1330 | 823 | 0 | 207 | 47 | 61 | 90 | 0 | 1330 |
| `update_project_document_conditions` | 1329 | 849 | 0 | 176 | 38 | 63 | 91 | 0 | 1329 |
| `save_project_draft` | 1309 | 889 | 0 | 137 | 34 | 63 | 90 | 78 | 1309 |
| `get_render_preview_crop` | 1301 | 831 | 0 | 179 | 39 | 61 | 90 | 0 | 1301 |
| `update_project_output_retention` | 1301 | 635 | 0 | 373 | 31 | 63 | 90 | 0 | 1301 |
| `locate_render_source` | 1219 | 799 | 0 | 119 | 52 | 61 | 90 | 0 | 1219 |
| `delete_project_file` | 1197 | 808 | 0 | 114 | 25 | 63 | 90 | 231 | 1197 |
| `inspect_attached_pdf` | 1166 | 722 | 0 | 135 | 23 | 63 | 125 | 0 | 1093 |
| `attach_project_revision` | 1155 | 789 | 0 | 80 | 31 | 63 | 91 | 0 | 1155 |
| `import_attached_tex_zip` | 1134 | 753 | 0 | 63 | 26 | 63 | 128 | 0 | 1061 |
| `get_project_document_state` | 1118 | 624 | 0 | 196 | 44 | 61 | 89 | 0 | 1118 |
| `get_project_revision_jobs` | 1093 | 762 | 0 | 67 | 11 | 61 | 89 | 0 | 1017 |
| `get_project_revision_diff` | 1075 | 535 | 0 | 242 | 45 | 61 | 89 | 0 | 1075 |
| `get_render_preview` | 1059 | 706 | 0 | 76 | 31 | 61 | 89 | 190 | 1059 |
| `get_attached_pdf_inspection` | 1050 | 602 | 0 | 153 | 39 | 61 | 90 | 0 | 1050 |
| `update_source_file` | 948 | 562 | 0 | 91 | 46 | 63 | 90 | 0 | 864 |
| `apply_project_revision_cleanup` | 947 | 371 | 0 | 274 | 42 | 63 | 89 | 0 | 947 |
| `open_project_draft` | 923 | 479 | 0 | 155 | 40 | 63 | 90 | 0 | 860 |
| `create_source` | 909 | 525 | 0 | 108 | 32 | 63 | 90 | 0 | 825 |
| `request_attached_pdf_inspection` | 901 | 486 | 0 | 102 | 23 | 92 | 89 | 0 | 901 |
| `get_project_revision_file` | 882 | 380 | 0 | 210 | 39 | 61 | 89 | 0 | 882 |
| `get_project_revision_downloads` | 873 | 279 | 0 | 294 | 42 | 61 | 89 | 0 | 873 |
| `render_project_draft` | 856 | 416 | 0 | 159 | 29 | 63 | 91 | 0 | 856 |
| `list_project_revision_files` | 847 | 369 | 0 | 185 | 38 | 61 | 89 | 0 | 847 |
| `get_authoring_guide` | 844 | 324 | 0 | 244 | 29 | 61 | 89 | 0 | 844 |
| `get_render_preview_sheet` | 828 | 432 | 0 | 97 | 46 | 61 | 90 | 0 | 828 |
| `retry_svg_render` | 826 | 243 | 0 | 299 | 37 | 63 | 90 | 0 | 826 |
| `get_project_draft_file` | 814 | 385 | 0 | 140 | 39 | 61 | 89 | 0 | 814 |
| `adopt_project_revision` | 792 | 366 | 0 | 145 | 27 | 63 | 91 | 0 | 792 |
| `compare_render_quality` | 771 | 394 | 0 | 107 | 20 | 61 | 89 | 0 | 771 |
| `plan_project_revision_cleanup` | 729 | 304 | 0 | 128 | 40 | 61 | 89 | 0 | 729 |
| `protect_project_revision` | 726 | 293 | 0 | 142 | 35 | 63 | 91 | 0 | 726 |
| `get_render_manifest` | 725 | 270 | 0 | 181 | 27 | 61 | 89 | 0 | 725 |
| `retry_render` | 721 | 342 | 0 | 100 | 35 | 63 | 91 | 99 | 721 |
| `get_render_diagnostics` | 721 | 342 | 0 | 96 | 33 | 61 | 89 | 0 | 721 |
| `get_project_revision_cleanup_status` | 704 | 235 | 0 | 173 | 33 | 61 | 89 | 0 | 704 |
| `get_render_quality_report` | 686 | 294 | 0 | 108 | 31 | 61 | 89 | 0 | 686 |
| `upload_source_chunk` | 674 | 311 | 0 | 87 | 25 | 63 | 91 | 0 | 674 |
| `list_project_pdf_reviews` | 651 | 235 | 0 | 139 | 25 | 61 | 89 | 0 | 651 |
| `request_render_quality_report` | 633 | 229 | 0 | 114 | 32 | 61 | 90 | 0 | 633 |
| `get_project_final_version` | 620 | 168 | 0 | 170 | 29 | 61 | 89 | 0 | 620 |
| `get_project` | 611 | 288 | 0 | 67 | 17 | 61 | 89 | 0 | 611 |
| `begin_source_upload` | 608 | 219 | 0 | 105 | 33 | 63 | 91 | 0 | 608 |
| `delete_source_file` | 591 | 229 | 0 | 71 | 41 | 63 | 91 | 0 | 591 |
| `create_project` | 582 | 234 | 0 | 82 | 20 | 63 | 91 | 0 | 582 |
| `get_source_upload_status` | 581 | 166 | 0 | 137 | 24 | 63 | 89 | 0 | 581 |
| `get_project_output_retention` | 573 | 233 | 0 | 55 | 29 | 61 | 89 | 0 | 573 |
| `get_source_attachment_status` | 569 | 157 | 0 | 126 | 28 | 63 | 89 | 0 | 569 |
| `rename_project` | 569 | 244 | 0 | 59 | 20 | 63 | 91 | 0 | 569 |
| `get_project_storage_usage` | 566 | 204 | 0 | 86 | 23 | 61 | 89 | 0 | 566 |
| `get_project_draft` | 559 | 168 | 0 | 118 | 28 | 61 | 89 | 0 | 559 |
| `finalize_source_upload` | 557 | 166 | 0 | 97 | 41 | 63 | 90 | 0 | 557 |
| `search_packages` | 546 | 217 | 0 | 55 | 31 | 61 | 89 | 0 | 546 |
| `create_source_ref` | 537 | 166 | 0 | 77 | 45 | 63 | 91 | 0 | 537 |
| `get_profile` | 529 | 62 | 116 | 63 | 21 | 73 | 89 | 0 | 529 |
| `delete_project` | 527 | 168 | 0 | 94 | 20 | 63 | 90 | 0 | 527 |
| `list_projects` | 520 | 195 | 0 | 65 | 19 | 61 | 89 | 0 | 520 |
| `check_packages` | 509 | 190 | 0 | 45 | 32 | 61 | 89 | 0 | 509 |
| `check_fonts` | 501 | 190 | 0 | 49 | 23 | 61 | 89 | 0 | 501 |
| `get_render_status` | 491 | 160 | 0 | 62 | 24 | 61 | 89 | 0 | 491 |
| `delete_render` | 478 | 160 | 0 | 54 | 20 | 63 | 90 | 0 | 478 |
| `list_authoring_profiles` | 467 | 62 | 0 | 110 | 44 | 61 | 89 | 0 | 467 |
| `cancel_render` | 462 | 160 | 0 | 38 | 20 | 63 | 90 | 0 | 462 |
| `get_renderer_capabilities` | 433 | 62 | 0 | 82 | 36 | 61 | 89 | 0 | 433 |
