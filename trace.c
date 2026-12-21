/* omsim-trace: run an omsim simulation and emit per-cycle atom snapshots as JSON.
 *
 * Usage: omsim-trace <puzzle.puzzle> <solution.solution> [max_frames=1200] [start_cycle]
 * With start_cycle, return that snapshot and up to max_frames consecutive
 * cycles. Without it, sample the entire solution as before.
 *
 * Output: {"frames":[{"cycle":N,"atoms":[[u,v,typeCode,bondMask],...],"moves":[...]},...],
 *          "outputs":[{"cycle":N,"index":i,"count":n},...], "complete":bool}
 * moves on frame N describe the transition from N-1 to N, when both exist.
 * Each group has a center and signed rotation in sixth-turns, or a delta.
 * Its atoms are at their destinations, before end-of-cycle glyphs and I/O.
 * grips[i] is the six-bit mask of occupied grippers on arm i, in local
 * directions. A grab instruction can close the arm without setting any bit.
 *
 * bondMask bits:
 *   bits 0..5   normal bonds in directions 0..5
 *   bits 6..11  triplex_R
 *   bits 12..17 triplex_Y
 *   bits 18..23 triplex_K
 */
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <inttypes.h>

#include "sim.h"
#include "parse.h"
#include "decode.h"

struct out_event {
    uint64_t cycle;
    uint32_t index;
    uint64_t count;
};

static int dump_atom(FILE *out, struct atom_at_position ap, int first) {
    atom a = ap.atom;
    if (!(a & VALID) || (a & REMOVED)) return first;
    int type_code = 0;
    for (int b = 1; b <= NUMBER_OF_ATOM_TYPES; ++b) {
        if (a & (1ULL << b)) { type_code = b; break; }
    }
    if (!type_code) return first;
    uint32_t bonds = 0;
    for (int d = 0; d < 6; ++d) {
        if (a & (1ULL << (NORMAL_BOND + d))) bonds |= 1u << d;
        if (a & (1ULL << (TRIPLEX_BOND_R + d))) bonds |= 1u << (6 + d);
        if (a & (1ULL << (TRIPLEX_BOND_Y + d))) bonds |= 1u << (12 + d);
        if (a & (1ULL << (TRIPLEX_BOND_K + d))) bonds |= 1u << (18 + d);
    }
    if (!first) fputc(',', out);
    fprintf(out, "[%d,%d,%d,%u]", ap.position.u, ap.position.v, type_code, bonds);
    return 0;
}

static void dump_moves(FILE *out, const struct board *board) {
    fputs(",\"moves\":[", out);
    for (size_t i = 0; i < board->movements.length; ++i) {
        const struct movement *m = &board->movements.movements[i];
        if (i) fputc(',', out);
        if (m->rotation) {
            struct vector center = (m->type & 3) == SWING_MOVEMENT ? m->base : m->absolute_grab_position;
            fprintf(out, "{\"center\":[%d,%d],\"rotation\":%d", center.u, center.v, m->rotation);
        } else {
            fprintf(out, "{\"delta\":[%d,%d]", m->translation.u, m->translation.v);
        }
        fputs(",\"atoms\":[", out);
        int first = 1;
        for (size_t j = 0; j < m->number_of_atoms; ++j) {
            first = dump_atom(out, board->moving_atoms.atoms_at_positions[m->first_atom_index + j], first);
        }
        fputs("]}", out);
    }
    fputc(']', out);
}

static void dump_frame(FILE *out, const struct solution *sol, struct board *board, uint64_t *last_cycle, int *first_frame) {
    if (!*first_frame) fputc(',', out);
    *first_frame = 0;
    fprintf(out, "{\"cycle\":%" PRIu64 ",\"atoms\":[", board->cycle);
    int first = 1;
    struct atom_grid *grid = &board->grid;
    for (uint32_t i = 0; i < GRID_ARRAY_PREFIX; ++i) {
        first = dump_atom(out, grid->atoms_at_positions[i], first);
    }
    for (uint32_t i = 0; i < grid->hash_capacity; ++i) {
        first = dump_atom(out, grid->atoms_at_positions[GRID_ARRAY_PREFIX + i], first);
    }
    for (uint32_t i = 0; i < board->number_of_overlapped_atoms; ++i) {
        first = dump_atom(out, board->overlapped_atoms[i], first);
    }
    fputs("],\"disjoint\":[", out);
    int first_db = 1;
    struct disjoint_bond_table *dbt = &board->disjoint_bond_table;
    for (uint32_t i = 0; i < dbt->size; ++i) {
        struct disjoint_bond db = dbt->bonds[i];
        if (vectors_equal(db.from_position, db.to_position)) continue;
        if (!first_db) fputc(',', out);
        first_db = 0;
        fprintf(out, "[%d,%d,%d,%d]", db.from_position.u, db.from_position.v,
            db.to_position.u, db.to_position.v);
    }
    fputs("],\"grips\":[", out);
    for (uint32_t i = 0; i < sol->number_of_arms; ++i) {
        if (i) fputc(',', out);
        uint32_t mask = (sol->arms[i].type & GRABBING_EVERYTHING) / GRABBING_LOW_BIT;
        fprintf(out, "%u", mask);
    }
    uint64_t delivered = 0;
    for (uint32_t i = 0; i < sol->number_of_inputs_and_outputs; ++i) {
        const struct input_output *io = &sol->inputs_and_outputs[i];
        if (io->type & OUTPUT) delivered += io->number_of_outputs;
    }
    fprintf(out, "],\"delivered\":%" PRIu64, delivered);
    if (board->cycle > 0 && *last_cycle == board->cycle - 1)
        dump_moves(out, board);
    fputc('}', out);
    *last_cycle = board->cycle;
}

int main(int argc, char **argv) {
    if (argc < 3) {
        fprintf(stderr, "usage: %s <puzzle> <solution> [max_frames] [start_cycle]\n", argv[0]);
        return 2;
    }
    uint32_t max_frames = argc > 3 ? (uint32_t)strtoul(argv[3], NULL, 10) : 1200;
    if (max_frames < 2) max_frames = 2;
    bool windowed = argc > 4;
    uint64_t start = windowed ? strtoull(argv[4], NULL, 10) : 0;

    struct puzzle_file *pf = parse_puzzle_file(argv[1]);
    struct solution_file *sf = parse_solution_file(argv[2]);
    if (!pf || !sf) {
        fprintf(stderr, "failed to parse puzzle or solution\n");
        return 1;
    }
    struct solution sol = {0};
    const char *error = NULL;
    if (!decode_solution(&sol, pf, sf, &error)) {
        fprintf(stderr, "failed to decode solution: %s\n", error ? error : "unknown error");
        return 1;
    }

    struct board board = {0};
    initial_setup(&sol, &board, sf->area);

    uint64_t expected_cycles = sf->solved && sf->cycles > 0 ? sf->cycles : 20000;
    uint64_t stride = 1;
    if (!windowed && expected_cycles > max_frames) {
        stride = (expected_cycles + max_frames - 1) / max_frames;
    }
    uint64_t limit = expected_cycles;
    if (windowed && start < limit && limit - start > max_frames)
        limit = start + max_frames;

    size_t io_count = sol.number_of_inputs_and_outputs;
    uint64_t *prev_outputs = calloc(io_count ? io_count : 1, sizeof(uint64_t));
    struct out_event *events = NULL;
    size_t event_count = 0, event_cap = 0;

    fputs("{\"frames\":[", stdout);
    int first_frame = 1;
    uint64_t last_cycle = UINT64_MAX;
    if (start == 0) dump_frame(stdout, &sol, &board, &last_cycle, &first_frame);

    while (board.cycle < limit && !board.complete && !board.collision) {
        for (size_t i = 0; i < io_count; ++i) {
            struct input_output *io = &sol.inputs_and_outputs[i];
            prev_outputs[i] = (io->type & OUTPUT) ? io->number_of_outputs : 0;
        }
        run(&sol, &board);
        if (board.cycle < start) continue;
        for (size_t i = 0; i < io_count; ++i) {
            struct input_output *io = &sol.inputs_and_outputs[i];
            if (!(io->type & OUTPUT)) continue;
            if (io->number_of_outputs > prev_outputs[i]) {
                if (event_count == event_cap) {
                    event_cap = event_cap ? event_cap * 2 : 16;
                    events = realloc(events, event_cap * sizeof(*events));
                }
                events[event_count++] = (struct out_event){
                    .cycle = board.cycle,
                    .index = io->puzzle_index,
                    .count = io->number_of_outputs,
                };
            }
        }
        if (board.cycle % stride == 0 || board.complete || board.collision || board.cycle == limit) {
            if (board.cycle != last_cycle) {
                dump_frame(stdout, &sol, &board, &last_cycle, &first_frame);
            }
        }
    }
    fputs("],\"outputs\":[", stdout);
    for (size_t i = 0; i < event_count; ++i) {
        if (i) fputc(',', stdout);
        fprintf(stdout, "{\"cycle\":%" PRIu64 ",\"index\":%u,\"count\":%" PRIu64 "}",
            events[i].cycle, events[i].index, events[i].count);
    }
    fprintf(stdout, "],\"complete\":%s,\"cycles\":%" PRIu64,
        board.complete ? "true" : "false", board.cycle);
    // A run of empty grabs may span a window boundary. Look ahead just
    // enough to locate the next displacement without sending more snapshots.
    if (windowed && sf->solved) {
        bool found = false;
        while (!found && board.cycle < expected_cycles && !board.complete && !board.collision) {
            run(&sol, &board);
            for (size_t i = 0; i < board.movements.length; ++i) {
                const struct movement *m = &board.movements.movements[i];
                // Pivoting a single atom leaves it on its original hex.
                if ((m->type & 3) == PIVOT_MOVEMENT && m->number_of_atoms == 1) continue;
                fprintf(stdout, ",\"followingMove\":%" PRIu64, board.cycle);
                found = true;
                break;
            }
        }
    }
    fputs("}\n", stdout);

    free(prev_outputs);
    free(events);
    destroy(&sol, &board);
    free_solution_file(sf);
    free_puzzle_file(pf);
    return 0;
}
